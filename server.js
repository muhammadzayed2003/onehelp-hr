const express = require("express");
const path = require("node:path");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const app = express();
const PORT = 3000;
const passcode = process.env.ONEHELP_HR_PASSCODE;

if (!passcode || passcode.length < 8) {
  console.error("Set ONEHELP_HR_PASSCODE to a passcode of at least 8 characters.");
  process.exit(1);
}

const db = new DatabaseSync(path.join(__dirname, "onehelp.db"));

db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    skills TEXT NOT NULL,
    is_open INTEGER NOT NULL DEFAULT 1,
    location TEXT NOT NULL DEFAULT '',
    employment_type TEXT NOT NULL DEFAULT ''
  )
`);

const columns = new Set(
  db.prepare("PRAGMA table_info(jobs)").all().map((column) => column.name)
);

if (!columns.has("location")) {
  db.exec("ALTER TABLE jobs ADD COLUMN location TEXT NOT NULL DEFAULT ''");
}

if (!columns.has("employment_type")) {
  db.exec("ALTER TABLE jobs ADD COLUMN employment_type TEXT NOT NULL DEFAULT ''");
}

const listJobs = db.prepare(`
  SELECT id, title, description, skills, location, employment_type
  FROM jobs
  WHERE is_open = 1
  ORDER BY id DESC
`);

const findJob = db.prepare(`
  SELECT id, title, description, skills, location, employment_type
  FROM jobs
  WHERE id = ? AND is_open = 1
`);

const insertJob = db.prepare(`
  INSERT INTO jobs (title, description, skills, location, employment_type)
  VALUES (?, ?, ?, ?, ?)
`);

const closeJob = db.prepare(`
  UPDATE jobs SET is_open = 0 WHERE id = ? AND is_open = 1
`);

const sessionDuration = 8 * 60 * 60 * 1000;
const sessions = new Map();

app.use(express.urlencoded({ extended: false, limit: "32kb" }));

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function readField(body, name) {
  return typeof body?.[name] === "string" ? body[name].trim() : "";
}

function page(title, content) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} | OneHelp</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #faf8f2; color: #26372f; font: 16px/1.55 "Segoe UI", Arial, sans-serif; }
    main { width: min(1020px, 92%); margin: 36px auto 64px; }
    nav { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    h1, h2, h3 { line-height: 1.2; }
    h1 { font: 500 clamp(32px, 5vw, 52px) Georgia, serif; margin-bottom: 12px; }
    h2 { margin-top: 0; }
    a { color: #365a40; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr)); gap: 16px; }
    .panel { padding: 22px; background: #fffefa; border: 1px solid #deddd2; border-radius: 12px; }
    .job { display: flex; flex-direction: column; align-items: flex-start; }
    .job h3 { margin: 0 0 8px; }
    .meta { color: #525e55; margin: 0 0 8px; }
    .description { white-space: pre-wrap; overflow-wrap: anywhere; }
    .job > a, .job > form { margin-top: auto; }
    .stack { display: grid; gap: 16px; }
    .narrow { max-width: 620px; }
    label { display: grid; gap: 4px; font-weight: 600; }
    input, textarea, select { width: 100%; padding: 10px; font: inherit; border: 1px solid #a9b2a8; border-radius: 6px; background: white; }
    textarea { resize: vertical; }
    button, .button { display: inline-block; width: fit-content; padding: 9px 14px; border: 0; border-radius: 6px; background: #365a40; color: white; font: inherit; text-decoration: none; cursor: pointer; }
    button:hover, .button:hover { background: #294831; }
    button.danger { background: #8a3434; padding: 4px 10px; min-height: 28px; font-size: 13px; line-height: 1.35; border-radius: 6px; }
    .panel form:has(button.danger) { margin-block: 12px 6px; }
    .approval-note { display:block; width:fit-content; margin:0 0 10px; color:#75532d; font-size:13px; font-weight:600; }
    button:disabled { opacity: .6; cursor: default; }
    .notice { padding: 10px 14px; background: #edf5eb; border-radius: 6px; }
    .cv-card { position: relative; isolation: isolate; overflow: hidden; container-type: inline-size; overflow-wrap: anywhere; }
    .cv-mark { position: absolute; inset: 0; z-index: -1; display: grid; place-items: center; pointer-events: none; user-select: none; font: 900 min(76cqw, 330px)/1 "Segoe UI Symbol", sans-serif; transform: rotate(-10deg); opacity: .105; text-shadow: 1px 2px 0 currentColor, 2px 4px 0 currentColor, 4px 7px 2px currentColor; }
    .cv-mark.passed { color: #18754a; opacity: .15; }
    .cv-mark.review { color:#af710f; opacity:.14; }
    .record-actions { display:flex; align-items:center; flex-wrap:wrap; gap:10px; margin-block:12px 8px; }
    .panel .record-actions form:has(button.danger) { margin:0; }
    .record-actions .review-link { font-size:13px; padding:5px 10px; line-height:1.4; }
    .cv-mark.failed { color: #a83436; }
    .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
    .workflow-list { display:grid; gap:12px; }
    .flow { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
    .flow span { border-radius:8px; background:#e7f1e8; padding:4px 9px; color:#285440; }
    .flow .failed { color:#923f42; background:#f6e9e5; }
    .workflow-total { color:#285440; font-variant-numeric:tabular-nums; }
  </style>
  <link rel="stylesheet" href="/theme.css">
  <script defer src="/navigation.js"></script>
</head>
<body>
  <main>${content}</main>
</body>
</html>`;
}

function getSession(req) {
  const cookies = req.headers.cookie || "";
  const match = cookies.match(/(?:^|;\s*)onehelp_hr=([a-f0-9]{64})(?:;|$)/);
  const session = match && sessions.get(match[1]);

  if (!session) return null;
  if (session.expiresAt > Date.now()) return session;

  sessions.delete(match[1]);
  return null;
}

function requireHrAction(req, res, next) {
  const session = getSession(req);

  if (!session) return res.redirect(303, "/manage-jobs.html");

  if (readField(req.body, "csrf") !== session.token) {
    return res.status(403).send("Please reopen Manage Jobs and try again.");
  }

  req.hrSession = session;
  next();
}

function csrfField(session) {
  return `<input type="hidden" name="csrf" value="${session.token}">`;
}

function jobDetails(job) {
  const location = escapeHtml(job.location || "Location not specified");
  const type = escapeHtml(job.employment_type || "Employment type not specified");
  const skills = escapeHtml(JSON.parse(job.skills).join(", "));

  return `
    <p class="meta">${location} · ${type}</p>
    <p class="description">${escapeHtml(job.description)}</p>
    <p><strong>Required skills</strong> ${skills}</p>`;
}

function loginPage(error = "", destination = "/manage-jobs.html") {
  return page("HR sign in", `
    <nav><a href="/hr.html">Back to dashboard</a></nav>
    <h1>${destination === "/ai-manager" ? "AI Manager" : destination === "/received-cvs" ? "Received CVs" : "Manage Jobs"}</h1>
    ${error ? `<p role="alert">${escapeHtml(error)}</p>` : ""}
    <form class="panel stack narrow" method="post" action="/hr/login">
      <input type="hidden" name="destination" value="${destination}">
      <label>HR passcode
        <input type="password" name="passcode" autocomplete="current-password" required>
      </label>
      <button type="submit">Enter</button>
    </form>`);
}

app.post("/hr/login", (req, res) => {
  const entered = Buffer.from(readField(req.body, "passcode"));
  const expected = Buffer.from(passcode);
  const destination = ["/ai-manager", "/received-cvs"].includes(req.body?.destination) ? req.body.destination : "/manage-jobs.html";

  res.set("Cache-Control", "no-store");

  if (entered.length !== expected.length || !timingSafeEqual(entered, expected)) {
    return res.status(401).send(loginPage("Incorrect passcode. Try again.", destination));
  }

  const previousSession = getSession(req);
  if (previousSession) sessions.delete(previousSession.id);

  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(id);
  }

  const id = randomBytes(32).toString("hex");
  sessions.set(id, {
    id,
    token: randomBytes(32).toString("hex"),
    expiresAt: now + sessionDuration,
  });

  res.cookie("onehelp_hr", id, {
    httpOnly: true,
    sameSite: "strict",
    maxAge: sessionDuration,
    path: "/",
  });

  res.redirect(303, destination);
});

app.post("/hr/logout", requireHrAction, (req, res) => {
  sessions.delete(req.hrSession.id);
  res.clearCookie("onehelp_hr", { path: "/" });
  res.redirect(303, "/manage-jobs.html");
});

db.exec(`
  CREATE TABLE IF NOT EXISTS email_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    sender TEXT NOT NULL,
    hr_inbox TEXT NOT NULL
  )
`);
const getEmailSettings = db.prepare("SELECT sender, hr_inbox FROM email_settings WHERE id = 1");
const saveEmailSettings = db.prepare(`
  INSERT INTO email_settings (id, sender, hr_inbox) VALUES (1, ?, ?)
  ON CONFLICT(id) DO UPDATE SET hr_inbox = excluded.hr_inbox
`);

app.post("/hr/email-settings", requireHrAction, (req, res) => {
  const existing = getEmailSettings.get();
  const sender = existing?.sender || readField(req.body, "sender");
  const inbox = existing ? readField(req.body, "hrInbox") : sender;
  const valid = value => value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
  if (!valid(sender) || !valid(inbox)) {
    return res.redirect(303, "/manage-jobs.html?result=email-invalid#email-settings");
  }
  saveEmailSettings.run(sender, inbox);
  res.redirect(303, "/manage-jobs.html?result=email-saved#email-settings");
});

function emailSettingsForm(session, result) {
  const settings = getEmailSettings.get();
  const feedback = new Map([
    ["email-saved", "Email settings saved."],
    ["email-invalid", "Enter a valid email address."]
  ]).get(result);
  return `<details class="panel narrow" id="email-settings" style="margin:18px 0" ${feedback ? "open" : ""}>
    <summary style="cursor:pointer"><strong>Email settings</strong></summary>
    ${feedback ? `<p class="notice" role="status">${feedback}</p>` : ""}
    <form class="stack" method="post" action="/hr/email-settings">
      ${csrfField(session)}
      ${settings ? `<p>Sender: <strong>${escapeHtml(settings.sender)}</strong></p>
        <label>HR notification inbox <input type="email" name="hrInbox" value="${escapeHtml(settings.hr_inbox)}" maxlength="254" required></label>` :
        `<label>Sender and HR email address <input type="email" name="sender" maxlength="254" required></label>`}
      <button type="submit">Save email settings</button>
    </form>
  </details>`;
}

app.get("/manage-jobs.html", (req, res) => {
  res.set("Cache-Control", "no-store");

  const session = getSession(req);
  if (!session) return res.send(loginPage());

  const jobs = listJobs.all();
  const messages = new Map([
    ["saved", "Vacancy posted successfully."],
    ["deleted", "Job removed from the open vacancies."],
    ["invalid", "Fill in every field and enter at least one required skill."],
  ]);
  const message = messages.get(req.query.result);

  const publicOrigin = process.env.ONEHELP_PUBLIC_ORIGIN || (req.protocol + "://" + req.get("host"));
  const cards = jobs.map((job) => `
    <article class="panel job">
      <h3>${escapeHtml(job.title)}</h3>
      ${jobDetails(job)}
      <details style="width:100%;margin:12px 0 18px">
        <summary class="button" style="cursor:pointer">External apply URL</summary>
        <div class="stack" style="margin-top:10px">
          <label>Application link
            <input readonly value="${escapeHtml(new URL("/apply/"+job.id+"?source=linkedin", publicOrigin).href)}" onclick="this.select()">
          </label>
          <button type="button" onclick="const box=this.parentElement.querySelector('input'); box.focus(); box.select(); try { this.textContent=document.execCommand('copy')?'Copied':'Press Ctrl+C'; } catch { this.textContent='Press Ctrl+C'; }">Copy link</button>
        </div>
      </details>
      <form method="post" action="/hr/jobs/${job.id}/delete"
            onsubmit="return confirm('Remove this job from open vacancies?')">
        ${csrfField(session)}
        <button class="danger" type="submit">Delete Job Post</button>
      </form>
    </article>
  `).join("");

  res.send(page("Manage Jobs", `
    <nav>
      <a href="/hr.html">Back to dashboard</a>
      <form method="post" action="/hr/logout">
        ${csrfField(session)}
        <button type="submit">Sign out</button>
      </form>
    </nav>

    <h1>Manage Jobs</h1>
    ${message ? `<p class="notice" role="status">${message}</p>` : ""}

    ${emailSettingsForm(session, req.query.result)}
    <section class="stack" aria-label="Open vacancies">
      <h2>Open vacancies (${jobs.length})</h2>
      ${cards ? `<div class="grid">${cards}</div>` : "<p>No open vacancies.</p>"}
    </section>

    <section class="panel narrow" style="margin-top: 24px">
      <h2>Post a New Job</h2>
      <form class="stack" method="post" action="/jobs">
        ${csrfField(session)}
        <label>Job title <input name="title" maxlength="120" required></label>
        <label>Location <input name="location" maxlength="120" placeholder="Karachi or Remote" required></label>
        <label>Employment type
          <select name="employmentType" required>
            <option value="">Select employment type</option>
            <option>Full-time</option>
            <option>Part-time</option>
            <option>Contract</option>
            <option>Internship</option>
          </select>
        </label>
        <label>Job description <textarea name="description" rows="5" maxlength="5000" required></textarea></label>
        <label>Required skills <input name="skills" maxlength="500" placeholder="Node.js, Express, SQL" required></label>
        <button type="submit">Post Vacancy</button>
      </form>
    </section>`));
});

app.post("/jobs", requireHrAction, (req, res) => {
  const title = readField(req.body, "title");
  const location = readField(req.body, "location");
  const employmentType = readField(req.body, "employmentType");
  const description = readField(req.body, "description");
  const skills = readField(req.body, "skills")
    .split(",")
    .map((skill) => skill.trim())
    .filter(Boolean);

  const allowedTypes = ["Full-time", "Part-time", "Contract", "Internship"];

  if (!title || !location || !description || skills.length === 0 ||
      !allowedTypes.includes(employmentType)) {
    return res.redirect(303, "/manage-jobs.html?result=invalid");
  }

  insertJob.run(title, description, JSON.stringify(skills), location, employmentType);
  res.redirect(303, "/manage-jobs.html?result=saved");
});

app.post("/hr/jobs/:id/delete", requireHrAction, (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id < 1 || closeJob.run(id).changes === 0) {
    return res.status(404).send("Open vacancy not found.");
  }

  res.redirect(303, "/manage-jobs.html?result=deleted");
});

app.get("/api/jobs", (_req, res) => {
  res.json(listJobs.all().map((job) => ({
    ...job,
    skills: JSON.parse(job.skills),
  })));
});

function hrQuery(req) { return req.query.from === "hr" ? "?from=hr" : ""; }

app.get("/apply.html", (req, res) => {
  const jobs = listJobs.all();

  const cards = jobs.map((job) => `
    <article class="panel job">
      <h3>${escapeHtml(job.title)}</h3>
      ${jobDetails(job)}
      <a class="button" href="/apply/${job.id}${hrQuery(req)}">Apply</a>
    </article>
  `).join("");

  res.send(page("Apply for a Job", `
    <nav><a href="${hrQuery(req) ? "/hr.html" : "/candidate.html"}">Back to dashboard</a></nav>
    <h1>Apply for a Job</h1>
    <h2>Open vacancies (${jobs.length})</h2>
    ${cards ? `<section class="grid">${cards}</section>` : "<p>No open vacancies right now.</p>"}
  `));
});

const multer = require("multer");
const receiveResume = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 4, fieldSize: 1024 }
}).single("resume");

db.exec(`
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    resume_pdf BLOB NOT NULL,
    submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);

const { screenResume } = require("./screening");
db.exec(`
  CREATE TABLE IF NOT EXISTS cv_screenings (
    application_id INTEGER PRIMARY KEY REFERENCES applications(id),
    result TEXT,
    problem TEXT
  )
`);

const nextApplication = db.prepare(`
  SELECT a.id, a.resume_pdf, j.skills FROM applications a
  JOIN jobs j ON j.id = a.job_id
  LEFT JOIN cv_screenings s ON s.application_id = a.id
  WHERE s.application_id IS NULL ORDER BY a.id LIMIT 1
`);

const recordScreening = db.prepare(`
  INSERT INTO cv_screenings (application_id, result, problem) VALUES (?, ?, ?)
`);

let screeningActive = false;
async function screenPendingApplications() {
  if (screeningActive || !process.env.GEMINI_API_KEY) return;
  screeningActive = true;
  try {
    let entry;
    while ((entry = nextApplication.get())) {
      let result = null;
      let problem = null;
      try {
        const skills = JSON.parse(entry.skills);
        result = JSON.stringify(await screenResume(entry.resume_pdf, skills, process.env.GEMINI_API_KEY));
      } catch (error) {
        const httpStatus = /HTTP (\d{3})/.exec(error.message);
        problem = httpStatus ? "Gemini returned HTTP " + httpStatus[1] :
          "Check the PDF and retry screening.";
      }
      if (db.prepare("SELECT 1 FROM applications WHERE id=?").get(entry.id)) recordScreening.run(entry.id, result, problem);
    }
  } catch (error) {
    console.error("Screening queue stopped:", error.message);
  } finally {
    screeningActive = false;
  }
}

function screeningDetails(entry, session) {
  if (entry.result) {
    const result = JSON.parse(entry.result);
    return `<p><strong>CV match score</strong> ${Number(result.score.toFixed(2))}% (${result.matchedCount} of ${result.total} required skills)</p>
      <p><strong>Matched skills</strong> ${escapeHtml(result.matched.join(", ") || "None")}</p>
      <p><strong>Missing skills</strong> ${escapeHtml(result.missing.join(", ") || "None")}</p>`;
  }
  if (!entry.problem) return "<p><strong>CV match score</strong> Awaiting screening</p>";
  return `<p><strong>Review required</strong> ${escapeHtml(entry.problem)}</p>
    <form method="post" action="/hr/applications/${entry.id}/retry">
      ${csrfField(session)}<button type="submit">Retry screening</button>
    </form>`;
}

const resetFailedScreening = db.prepare("DELETE FROM cv_screenings WHERE application_id = ? AND problem IS NOT NULL");
app.post("/hr/applications/:id/retry", requireHrAction, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.sendStatus(400);
  resetFailedScreening.run(id);
  void screenPendingApplications();
  res.redirect(303, "/received-cvs");
});

if (!db.prepare("PRAGMA table_info(applications)").all().some(column => column.name === "source")) {
  db.exec("ALTER TABLE applications ADD COLUMN source TEXT NOT NULL DEFAULT 'form'");
}

function sourceName(value) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9 _-]{0,39}$/i.test(value)) return "form";
  return value.toLowerCase();
}
function sourceLabel(value) {
  const names = {form:"OneHelp form",linkedin:"LinkedIn",instagram:"Instagram",shared:"Shared link",webhook:"Webhook"};
  return Object.hasOwn(names,value) ? names[value] : value;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS application_counter (slot INTEGER PRIMARY KEY, last_id INTEGER NOT NULL);
  INSERT OR IGNORE INTO application_counter SELECT 1,coalesce(max(id),0) FROM applications;
  CREATE TRIGGER IF NOT EXISTS advance_application_counter AFTER INSERT ON applications
  BEGIN UPDATE application_counter SET last_id=max(last_id,new.id) WHERE slot=1; END;
`);
const saveApplication = db.prepare(`
  INSERT INTO applications (id, job_id, name, email, phone, resume_pdf, source)
  SELECT (SELECT last_id+1 FROM application_counter WHERE slot=1), id, ?, ?, ?, ?, ? FROM jobs WHERE id = ? AND is_open = 1
`);

app.post("/applications", handleApplication);
function handleApplication(req, res, next) {
  receiveResume(req, res, (error) => {
    function showProblem(message, status = 400) {
      return res.status(status).send(page("Application", `
        <a href="/apply.html${hrQuery(req)}">Back to vacancies</a>
        <h1>Application could not be submitted</h1>
        <p>${escapeHtml(message)}</p>
      `));
    }

    if (error) {
      if (error.code === "LIMIT_FILE_SIZE") return showProblem("Choose a PDF up to 5 MB.", 413);
      return showProblem("Check the form and attach one PDF file.");
    }

    const name = readField(req.body, "name");
    const phone = readField(req.body, "phone");
    const email = readField(req.body, "email");
    const jobId = Number(readField(req.body, "jobId"));
    const pdf = req.file?.buffer;

    if (!name || !phone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return showProblem("Enter your full name, phone number and email address.");
    }
    if (!pdf || pdf.subarray(0, 5).toString("ascii") !== "%PDF-") {
      return showProblem("Attach your CV as a PDF.");
    }
    if (!Number.isSafeInteger(jobId) || jobId < 1) return showProblem("Select an open vacancy.");

    try {
      const result = saveApplication.run(name, email, phone, pdf, sourceName(req.query.source), jobId);
      if (!result.changes) return showProblem("This vacancy has closed.", 409);
      void screenPendingApplications();
      return res.redirect(303, "/application-received" + hrQuery(req));
    } catch (databaseError) {
      return next(databaseError);
    }
  });
}

db.exec(`
  CREATE TABLE IF NOT EXISTS hr_approvals (
    application_id INTEGER PRIMARY KEY REFERENCES applications(id),
    approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);

function screeningOutcome(entry) {
  if (!entry.result) return "pending";
  const { matchedCount, total } = JSON.parse(entry.result);
  const margin = matchedCount * 100 - total * 80;
  if (margin < 0) return "failed";
  return margin > 0 || entry.approved_at ? "passed" : "pending";
}

function cardMark(entry) {
  const outcome = screeningOutcome(entry);
  if (outcome === "pending") return entry.result ? '<span class="cv-mark review" aria-hidden="true">!</span><span class="approval-note">Awaiting HR approval</span>' : "";
  const label = outcome === "passed" ? "Passed screening" : "Below screening threshold";
  const symbol = outcome === "passed" ? "&#10003;" : "&#10005;";
  return `<span class="cv-mark ${outcome}" aria-hidden="true">${symbol}</span><span class="sr-only">${label}</span>`;
}

const receivedApplications = db.prepare(`
  SELECT a.id, a.name, a.email, a.phone, a.submitted_at, a.source, j.title, s.result, s.problem, h.approved_at
  FROM applications AS a JOIN jobs AS j ON j.id = a.job_id
  LEFT JOIN cv_screenings s ON s.application_id = a.id
  LEFT JOIN hr_approvals h ON h.application_id = a.id
  ORDER BY a.id DESC
`);

app.get("/received-cvs", (req, res) => {
  res.set("Cache-Control", "no-store");
  const session = getSession(req);
  if (!session) return res.send(loginPage("", "/received-cvs"));

  const applications = receivedApplications.all();
  const cards = applications.map((entry) => `
    <article class="panel cv-card">${cardMark(entry)}
      <h2>${escapeHtml(entry.name)}</h2>
      <p><strong>Applied for</strong> ${escapeHtml(entry.title)}</p>
      <p><strong>Email</strong> ${escapeHtml(entry.email)}</p>
      <p><strong>Phone</strong> ${escapeHtml(entry.phone)}</p>
      <p><strong>Source</strong> ${escapeHtml(sourceLabel(entry.source))}</p>
      <p><strong>Received</strong> ${escapeHtml(entry.submitted_at)} UTC</p>
      ${screeningDetails(entry, session)}
      <a class="button" href="/received-cvs/${entry.id}/pdf" download>Download CV</a>
      ${recordActions(entry,session,"/received-cvs")}
    </article>`).join("");

  res.send(page("Received CVs", `
    <nav><a href="/hr.html">Back to dashboard</a></nav>
    <h1>Received CVs (${applications.length})</h1>
    ${cards ? `<section class="grid">${cards}</section>` : "<p>No applications received yet.</p>"}
  `));
});

function recordActions(entry, session, from) {
  const awaiting = entry.result && screeningOutcome(entry) === "pending";
  const review = awaiting && from !== "/ai-manager/approval"
    ? `<a class="button review-link" href="/ai-manager/approval?application=${entry.id}">Review for approval</a>` : "";
  return `<div class="record-actions">${review}${removeButton(entry.id,session,from)}</div>`;
}

function removeButton(id, session, from) {
  return `<form method="post" action="/hr/applications/${id}/remove"
    onsubmit="return confirm('Permanently delete this application, its PDF and screening records?')">
    ${csrfField(session)}<input type="hidden" name="from" value="${from}">
    <button type="submit" class="danger">Remove application</button></form>`;
}

app.post("/hr/applications/:id/remove", requireHrAction, (req,res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.sendStatus(400);
  const destinations = ["/received-cvs","/ai-manager/talent","/ai-manager/approval","/ai-manager/workflow"];
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const table of ["mail_attempts","screening_email_receipts","hr_approvals","cv_screenings"]) {
      db.prepare("DELETE FROM "+table+" WHERE application_id=?").run(id);
    }
    db.prepare("DELETE FROM applications WHERE id=?").run(id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  res.redirect(303,destinations.includes(req.body.from) ? req.body.from : "/received-cvs");
});

const findResume = db.prepare("SELECT resume_pdf FROM applications WHERE id = ?");
app.get("/received-cvs/:id/pdf", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!getSession(req)) return res.status(403).send("Sign in to Received CVs to download this file.");
  const id = Number(req.params.id);
  const entry = Number.isSafeInteger(id) && id > 0 ? findResume.get(id) : null;
  if (!entry) return res.status(404).send("CV not found.");
  res.attachment(`application-${id}.pdf`);
  res.set("X-Content-Type-Options", "nosniff");
  res.send(Buffer.from(entry.resume_pdf));
});

app.get("/application-received", (req, res) => {
  res.send(page("Application received", `
    <a href="/apply.html${hrQuery(req)}">Back to vacancies</a>
    <h1>Application received</h1>
    <p>Thank you for applying. OneHelp has received your CV.</p>
  `));
});

app.get("/apply/:id", (req, res) => {
  const id = Number(req.params.id);
  const job = Number.isSafeInteger(id) && id > 0 ? findJob.get(id) : null;

  if (!job) {
    return res.status(404).send(page("Vacancy unavailable", `
      <a href="/apply.html${hrQuery(req)}">Back to vacancies</a>
      <h1>This vacancy is no longer available</h1>
    `));
  }

  res.send(page(`Apply for ${job.title}`, `
    <nav><a href="/apply.html${hrQuery(req)}">Back to vacancies</a></nav>
    <h1>Apply for ${escapeHtml(job.title)}</h1>
    <section class="panel narrow">
      ${jobDetails(job)}
      <form class="stack" method="post" action="/applications?source=${encodeURIComponent(sourceName(req.query.source))}${hrQuery(req) ? "&amp;from=hr" : ""}" enctype="multipart/form-data">
        <input type="hidden" name="jobId" value="${job.id}">
        <label>Full name <input name="name" autocomplete="name" required></label>
        <label>Email address <input type="email" name="email" autocomplete="email" required></label>
        <label>Phone number <input type="tel" name="phone" autocomplete="tel" required></label>
        <label>CV (PDF) <input type="file" name="resume" accept=".pdf,application/pdf" required></label>
        <button type="submit">Submit application</button>
        <p class="meta">Upload one PDF, up to 5 MB.</p>
      </form>
    </section>`));
});

const talentSql = `
  SELECT a.id, a.name, j.title, s.result, h.approved_at
  FROM applications a JOIN jobs j ON j.id = a.job_id
  JOIN cv_screenings s ON s.application_id = a.id
  LEFT JOIN hr_approvals h ON h.application_id = a.id
  WHERE json_extract(s.result, '$.matchedCount') * 100 >= json_extract(s.result, '$.total') * 80
`;
const talentList = db.prepare(talentSql + " ORDER BY a.id DESC");
const approveCandidate = db.prepare(`
  INSERT OR IGNORE INTO hr_approvals (application_id)
  SELECT application_id FROM cv_screenings WHERE application_id = ?
    AND json_extract(result, '$.matchedCount') * 100 = json_extract(result, '$.total') * 80
`);

// The mail sender records a row after the provider accepts the relevant email.
db.exec(`
  CREATE TABLE IF NOT EXISTS screening_email_receipts (
    application_id INTEGER NOT NULL REFERENCES applications(id),
    kind TEXT NOT NULL CHECK(kind IN ('candidate_pass','hr_pass','candidate_fail')),
    sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(application_id, kind)
  )
`);

const mailedApplications = db.prepare(`
  SELECT a.id, a.name, a.source, s.result, h.approved_at,
         max(r.kind = 'candidate_pass') AS candidate_pass,
         max(r.kind = 'hr_pass') AS hr_pass,
         max(r.kind = 'candidate_fail') AS candidate_fail
  FROM screening_email_receipts r
  JOIN applications a ON a.id = r.application_id
  JOIN cv_screenings s ON s.application_id = a.id
  LEFT JOIN hr_approvals h ON h.application_id = a.id
  GROUP BY a.id
  ORDER BY max(r.sent_at) DESC, a.id DESC
`);

app.use("/ai-manager", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!getSession(req)) return res.send(loginPage("", "/ai-manager"));
  next();
});

app.get("/ai-manager", (_req, res) => {
  res.send(page("AI Manager", `
    <nav><a href="/hr.html">Back to dashboard</a></nav><h1>AI Manager</h1>
    <section class="grid">
      <a class="panel" href="/ai-manager/workflow">Automations Done</a>
      <a class="panel" href="/ai-manager/talent">Talent Pool</a>
      <a class="panel" href="/ai-manager/approval">HR Approval</a>
    </section>`));
});

const managerBack = '<nav><a href="/ai-manager">Back to AI Manager</a></nav>';
app.get("/ai-manager/workflow", (req, res) => {
  const rows = [];
  for (const entry of mailedApplications.all()) {
    const outcome = screeningOutcome(entry);
    const passed = outcome === "passed";
    const complete = passed ? entry.candidate_pass && entry.hr_pass :
      outcome === "failed" && entry.candidate_fail;
    if (!complete) continue;
    const source = escapeHtml(sourceLabel(entry.source));
    const stages = [source, passed ? "Screening passed" : "Screening failed", "Candidate emailed"];
    if (passed) stages.push("HR emailed");
    const steps = stages.map((text, i) => `<span class="${!passed && i === 1 ? "failed" : ""}">${text}</span>`);
    rows.push(`<article class="panel"><h2>${escapeHtml(entry.name)}</h2>
      <div class="flow">${steps.join(' <b aria-hidden="true">&#8594;</b> ')}</div>${removeButton(entry.id,getSession(req),"/ai-manager/workflow")}</article>`);
  }
  res.send(page("Automations Done", `${managerBack}
    <h1 class="workflow-total">Automations Done (${rows.length})</h1>
    <div class="workflow-list">${rows.join("")}</div>`));
});

function talentPage(req, res, approvalOnly) {
  const session = getSession(req);
  const title = approvalOnly ? "HR Approval" : "Talent Pool";
  const cards = [];
  for (const row of talentList.all()) {
    const result = JSON.parse(row.result);
    const boundary = result.matchedCount * 100 === result.total * 80;
    const awaiting = boundary && !row.approved_at;
    if (approvalOnly && (!awaiting || (req.query.application && String(row.id) !== req.query.application))) continue;
    const status = awaiting ? "HR approval awaited" : row.approved_at ? "HR approved" : "Passed screening";
    cards.push(`<article class="panel cv-card">${cardMark(row)}
      <h2>${escapeHtml(row.name)}</h2><p>${escapeHtml(row.title)}</p>
      <p><strong>CV match score</strong> ${Number(result.score.toFixed(2))}% (${result.matchedCount} of ${result.total} skills)</p>
      <p style="color:${awaiting ? '#785325' : '#285440'}"><strong>${status}</strong></p>
      <a href="/received-cvs/${row.id}/pdf" download>Download CV</a>
      ${recordActions(row,session,approvalOnly ? "/ai-manager/approval" : "/ai-manager/talent")}
      ${approvalOnly ? `<form method="post" action="/ai-manager/approve/${row.id}">
        ${csrfField(session)}<button type="submit">Approve candidate</button></form>` : ""}
    </article>`);
  }
  res.send(page(title, `${managerBack}<h1>${title} (${cards.length})</h1>
    ${!approvalOnly && process.env.ONEHELP_SHEET_URL ? `<p><a class="button" href="${escapeHtml(process.env.ONEHELP_SHEET_URL)}" target="_blank" rel="noopener noreferrer">Open Google Sheet</a></p>` : ""}
    ${cards.length ? '<section class="grid">' + cards.join("") + '</section>' :
      approvalOnly ? '<p>No candidates are awaiting HR approval.</p>' : '<p>No candidates in the talent pool yet.</p>'}`));
}

app.get("/ai-manager/talent", (req, res) => talentPage(req, res, false));
app.get("/ai-manager/approval", (req, res) => talentPage(req, res, true));
app.post("/ai-manager/approve/:id", requireHrAction, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.sendStatus(400);
  approveCandidate.run(id);
  res.redirect(303, "/ai-manager/talent");
});

app.use(express.static(path.join(__dirname, "public")));

app.listen(PORT, "localhost", () => {
  require("./onehelp-mail").start(db);
  if (!process.env.GEMINI_API_KEY) console.log("CV screening awaits GEMINI_API_KEY.");
  void screenPendingApplications();
  console.log(`OneHelp HR is running at http://localhost:${PORT}`);
});