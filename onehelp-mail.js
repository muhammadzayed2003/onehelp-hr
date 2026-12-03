"use strict";

const { google } = require("googleapis");
const { query, transaction } = require("./database");

function isConfigured() {
  return [
    "GMAIL_CLIENT_ID",
    "GMAIL_CLIENT_SECRET",
    "GMAIL_REFRESH_TOKEN",
    "GMAIL_SENDER"
  ].every(name => Boolean(process.env[name]));
}

function validEmail(value) {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

async function deliver(message) {
  const sender = process.env.GMAIL_SENDER.trim();

  if (!validEmail(sender) || !validEmail(message.to)) {
    throw new Error("Invalid email address.");
  }

  if (message.sender.toLowerCase() !== sender.toLowerCase()) {
    throw new Error("Gmail sender mismatch.");
  }

  const auth = new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID,
    process.env.GMAIL_CLIENT_SECRET
  );

  auth.setCredentials({
    refresh_token: process.env.GMAIL_REFRESH_TOKEN
  });

  const gmail = google.gmail({
    version: "v1",
    auth
  });

  const subject = Buffer.from(
    message.subject.replace(/[\r\n]+/g, " "),
    "utf8"
  ).toString("base64");

  const body = Buffer.from(message.body, "utf8")
    .toString("base64")
    .match(/.{1,76}/g)?.join("\r\n") || "";

  const rawMessage = [
    `From: OneHelp HR <${sender}>`,
    `To: ${message.to}`,
    `Subject: =?UTF-8?B?${subject}?=`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    body
  ].join("\r\n");

  const response = await gmail.users.messages.send({
    userId: "me",
    requestBody: {
      raw: Buffer.from(rawMessage, "utf8").toString("base64url")
    }
  }, {
    retry: false
  });

  if (!response.data.id) {
    throw new Error("Gmail did not return a message ID.");
  }

  return response.data.id;
}

async function hasSent(id, kind) {
  const result = await query(
    `SELECT 1 FROM screening_email_receipts
     WHERE application_id=$1 AND kind=$2`,
    [id, kind]
  );

  return result.rowCount > 0;
}

function start(send = deliver) {
  if (send === deliver && !isConfigured()) {
    console.log("Gmail OAuth configuration missing.");
    return null;
  }

  let busy = false;

  async function tick() {
    if (busy) return;
    busy = true;

    try {
      const settings = await query(
        "SELECT sender, hr_inbox FROM email_settings WHERE id=1"
      );

      const config = settings.rows[0];

      if (!config) return;

      if (
        send === deliver &&
        config.sender.toLowerCase() !==
        process.env.GMAIL_SENDER.trim().toLowerCase()
      ) {
        console.error("Gmail sender configuration mismatch.");
        return;
      }

      const result = await query(`
        SELECT a.id, a.email, a.name, j.title,
               s.result, h.approved_at
        FROM applications a
        JOIN jobs j ON j.id=a.job_id
        JOIN cv_screenings s ON s.application_id=a.id
        LEFT JOIN hr_approvals h ON h.application_id=a.id
        WHERE a.id > (
          SELECT after_id FROM mail_activation WHERE id=1
        )
        ORDER BY a.id
      `);

      for (const a of result.rows) {

        async function notify(kind, to, subject, body) {
          if (await hasSent(a.id, kind)) return;

          const claim = await query(`
            INSERT INTO mail_attempts
              (application_id, kind, status)
            SELECT id, $1, 'sending'
            FROM applications WHERE id=$2
            ON CONFLICT (application_id, kind)
            DO NOTHING
          `, [kind, a.id]);

          if (!claim.rowCount) return;

          try {
            await send({
              sender: config.sender,
              to,
              subject,
              body
            });
          } catch (error) {
            await query(`
              UPDATE mail_attempts
              SET status='check delivery'
              WHERE application_id=$1 AND kind=$2
            `, [a.id, kind]);

            console.error(
              "Check Gmail delivery:", a.id, kind
            );
            return;
          }

          await transaction(async client => {
            const recorded = await client.query(`
              UPDATE mail_attempts
              SET status='sent'
              WHERE application_id=$1 AND kind=$2
            `, [a.id, kind]);

            if (
              recorded.rowCount &&
              ["candidate_pass", "candidate_fail", "hr_pass"]
                .includes(kind)
            ) {
              await client.query(`
                INSERT INTO screening_email_receipts
                  (application_id, kind)
                VALUES ($1, $2)
                ON CONFLICT (application_id, kind)
                DO NOTHING
              `, [a.id, kind]);
            }
          });

          console.log("Gmail accepted email:", a.id, kind);
        }

        if (!a.result) continue;

        const role = a.title.replace(/[\r\n]+/g, " ");

        const r = typeof a.result === "string"
          ? JSON.parse(a.result)
          : a.result;

        if (
          !Number.isInteger(r.total) ||
          !Number.isInteger(r.matchedCount) ||
          r.total <= 0 ||
          r.matchedCount < 0 ||
          r.matchedCount > r.total
        ) continue;

        const margin =
          100 * r.matchedCount - 80 * r.total;

        if (
          margin < 0 &&
          await hasSent(a.id, "candidate_pass")
        ) continue;

        if (margin === 0) {
          await notify(
            "hr_review",
            config.hr_inbox,
            "HR approval requested: " + role,
            a.name + " scored 80% and is on the approval list. " +
            "Please open AI Manager > HR Approval " +
            "to review the application."
          );

          if (!a.approved_at) continue;
        }

        if (margin < 0) {
          await notify(
            "candidate_fail",
            a.email,
            "Your OneHelp application: " + role,
            "Hello " + a.name + ",\n\n" +
            "Thank you for applying for " + role + ". " +
            "We will not be proceeding with this application. " +
            "We appreciate your interest and will consider " +
            "you for future opportunities.\n\nOneHelp HR"
          );
        } else {
          await notify(
            "candidate_pass",
            a.email,
            "Shortlisted at OneHelp: " + role,
            "Hello " + a.name + ",\n\n" +
            "Congratulations! You have been shortlisted for " +
            role + ". Our HR team will contact you to schedule " +
            "your interview.\n\nOneHelp HR"
          );

          if (!(await hasSent(a.id, "candidate_pass"))) {
            continue;
          }

          const score = Number(
            (100 * r.matchedCount / r.total).toFixed(2)
          );

          await notify(
            "hr_pass",
            config.hr_inbox,
            "New shortlisted profile: " + role,
            "Hello HR team,\n\n" +
            "A new profile has been received and shortlisted for " +
            role + ".\n\nCandidate: " + a.name +
            "\nCV match score: " + score + "% (" +
            r.matchedCount + " of " + r.total +
            " required skills)\n\n" +
            "The OneHelp AI agent has sent the shortlist email " +
            "to the candidate. Please contact " + a.name +
            " at " + a.email +
            " to agree on an interview date and time.\n\nOneHelp HR"
          );
        }
      }
    } catch (error) {
      console.error("OneHelp email worker encountered an error.");
    } finally {
      busy = false;
    }
  }

  void tick();

  const timer = setInterval(tick, 10000);
  timer.unref();

  console.log("OneHelp Gmail HTTPS worker started.");

  return { tick, timer };
}

module.exports = { start, deliver, isConfigured };
