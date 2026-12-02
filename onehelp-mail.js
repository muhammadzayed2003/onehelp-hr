"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");

function deliver(message) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-File",
      path.join(__dirname, "send-onehelp-mail.ps1")], { windowsHide: true, stdio: ["pipe","ignore","pipe"] });
    let error = "";
    child.stderr.on("data", chunk => { error += chunk.toString(); });
    child.once("error", reject);
    child.stdin.on("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(error.trim() || "Email submission failed.")));
    child.stdin.end(JSON.stringify(message));
  });
}

function start(db, send = deliver) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mail_activation (id INTEGER PRIMARY KEY, after_id INTEGER NOT NULL);
    INSERT OR IGNORE INTO mail_activation SELECT 1, COALESCE(MAX(id),0) FROM applications;
    CREATE TABLE IF NOT EXISTS mail_attempts (
      application_id INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
      PRIMARY KEY(application_id,kind)
    );
  `);
  const rows = db.prepare(`
    SELECT a.id,a.email,a.name,j.title,s.result,h.approved_at
    FROM applications a JOIN jobs j ON j.id=a.job_id
    LEFT JOIN cv_screenings s ON s.application_id=a.id
    LEFT JOIN hr_approvals h ON h.application_id=a.id
    WHERE a.id > (SELECT after_id FROM mail_activation WHERE id=1) ORDER BY a.id
  `);
  const settings = db.prepare("SELECT sender, hr_inbox FROM email_settings WHERE id=1");
  const claim = db.prepare("INSERT OR IGNORE INTO mail_attempts SELECT id,?,'sending' FROM applications WHERE id=?");
  const finish = db.prepare("UPDATE mail_attempts SET status=? WHERE application_id=? AND kind=?");
  const receipt = db.prepare("INSERT OR IGNORE INTO screening_email_receipts(application_id,kind) VALUES(?,?)");
  const sent = db.prepare("SELECT 1 FROM screening_email_receipts WHERE application_id = ? AND kind = ?");
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const config = settings.get();
      if (!config) return;
      for (const a of rows.all()) {
        const notify = async (kind,to,subject,body) => {
          if (!claim.run(kind,a.id).changes) return;
          try {
            await send({sender:config.sender,to,subject,body});
          } catch (e) {
            finish.run("check delivery",a.id,kind);
            console.error("Check Gmail delivery for application", a.id, kind, e.message);
            return;
          }
          db.exec("BEGIN");
          try {
            const recorded = finish.run("sent",a.id,kind);
            if (recorded.changes && ["candidate_pass","candidate_fail","hr_pass"].includes(kind)) receipt.run(a.id,kind);
            db.exec("COMMIT");
          } catch (error) {
            db.exec("ROLLBACK");
            throw error;
          }
        };
        const role = a.title.replace(/[\r\n]+/g," ");
        if (!a.result) continue;
        const r = JSON.parse(a.result);
        const margin = 100*r.matchedCount - 80*r.total;
        if (margin < 0 && sent.get(a.id,"candidate_pass")) continue;
        if (margin === 0) {
          await notify("hr_review",config.hr_inbox,"HR approval requested: "+role,
            a.name+" scored 80% and is on the approval list. Please open AI Manager > HR Approval to review the application.");
          if (!a.approved_at) continue;
        }
        if (margin < 0) {
          await notify("candidate_fail",a.email,"Your OneHelp application: "+role,
            "Hello "+a.name+",\n\nThank you for applying for "+role+". We will not be proceeding with this application. We appreciate your interest and will consider you for future opportunities.\n\nOneHelp HR");
        } else {
          await notify("candidate_pass",a.email,"Shortlisted at OneHelp: "+role,
            "Hello "+a.name+",\n\nCongratulations! You have been shortlisted for "+role+". Our HR team will contact you to schedule your interview.\n\nOneHelp HR");
          if (!sent.get(a.id, "candidate_pass")) continue;
          const score = Number((100 * r.matchedCount / r.total).toFixed(2));
          await notify("hr_pass", config.hr_inbox, "New shortlisted profile: " + role,
            "Hello HR team,\n\nA new profile has been received and shortlisted for " + role + ".\n\n" +
            "Candidate: " + a.name + "\nCV match score: " + score + "% (" + r.matchedCount + " of " + r.total + " required skills)\n\n" +
            "The OneHelp AI agent has sent the shortlist email to the candidate. Please contact " +
            a.name + " at " + a.email + " to agree on an interview date and time.\n\nOneHelp HR");
        }
      }
    } catch (e) { console.error("OneHelp email worker:",e.message); }
    finally { busy = false; }
  }
  void tick();
  const timer = setInterval(tick,10000);
  timer.unref();
  return {tick, timer};
}
module.exports = {start};
