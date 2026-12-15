import express from "express";
import cors from "cors";
import mongoose from "mongoose";

const app = express();
app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "25mb" }));

const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI;
// Reads strictly from Railway Environment Variables (never hardcoded in GitHub)
const API_KEY = (process.env.GEMINI_API_KEY || "").trim();

const MODEL_NAME = "gemini-3.5-flash-lite";
const STRICT_AI_CUTOFF = 95;

// ==========================================
// MONGODB SCHEMAS (CLOUD SYNC)
// ==========================================
const StudentSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true },
  batch: { type: String, required: true },
  subject: { type: String, required: true }
});

const AssignmentSchema = new mongoose.Schema({
  assignmentId: { type: String, required: true, unique: true },
  batch: { type: String, required: true },
  subject: { type: String, required: true },
  title: { type: String, required: true },
  maxMarks: { type: Number, required: true },
  tasks: [String],
  createdAt: { type: String, default: () => new Date().toLocaleDateString() }
});

const SubmissionSchema = new mongoose.Schema({
  assignmentId: String,
  assignmentTitle: String,
  batch: String,
  subject: String,
  studentName: String,
  studentEmail: { type: String, lowercase: true },
  fileName: String,
  driveLink: String,
  maxMarks: Number,
  marksAwarded: Number,
  aiConfidence: Number,
  plagiarismScore: Number,
  summaryExtract: String,
  feedback: String,
  submittedAt: { type: String, default: () => new Date().toLocaleString() }
});

const Student = mongoose.model("Student", StudentSchema);
const Assignment = mongoose.model("Assignment", AssignmentSchema);
const Submission = mongoose.model("Submission", SubmissionSchema);

async function seedInitialData() {
  const count = await Student.countDocuments();
  if (count === 0) {
    await Student.create({
      name: "Ali Raza",
      email: "ali.raza@student.edu",
      batch: "Batch-2026-A",
      subject: "Digital Business & AI"
    });
    await Assignment.create({
      assignmentId: "ASG-101",
      batch: "Batch-2026-A",
      subject: "Digital Business & AI",
      title: "AI Adoption in Small Retail Stores",
      maxMarks: 20,
      tasks: [
        "Task 1 (6 Marks): Identify 3 operational bottlenecks in local retail shops.",
        "Task 2 (8 Marks): Propose low-cost AI tools for inventory and customer WhatsApp automation.",
        "Task 3 (6 Marks): Estimate monthly cost vs. expected time saved in a clear summary."
      ]
    });
  }
}

function normalizePct(val) {
  const n = Number(val);
  if (Number.isNaN(n) || n <= 0) return 0;
  const scaled = n <= 1 ? n * 100 : n;
  return Math.min(100, Math.max(0, Math.round(scaled)));
}

async function callModel(parts) {
  if (!API_KEY) throw new Error("GEMINI_API_KEY is not set in Railway Variables.");

  const isVertexKey = API_KEY.startsWith("AQ.");
  const url = isVertexKey
    ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${MODEL_NAME}:generateContent?key=${encodeURIComponent(API_KEY)}`
    : `https://generativelanguage.googleapis.com/v1beta/models/${MODEL_NAME}:generateContent?key=${encodeURIComponent(API_KEY)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { temperature: 0.15, responseMimeType: "application/json" }
    })
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Gemini API error");
  return JSON.parse(data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}");
}

// ==========================================
// API ROUTES
// ==========================================
app.get("/", (req, res) => {
  res.json({ status: "EduPulse AI Backend & MongoDB Sync Active" });
});

app.post("/api/login/student", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const student = await Student.findOne({ email });
    if (!student) return res.status(404).json({ error: "Email not registered. Contact your Teacher/Admin." });
    res.json(student);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/state", async (req, res) => {
  try {
    const [students, assignments, submissions] = await Promise.all([
      Student.find().sort({ _id: -1 }),
      Assignment.find().sort({ _id: -1 }),
      Submission.find().sort({ _id: -1 })
    ]);
    res.json({ students, assignments, submissions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/students", async (req, res) => {
  try {
    const { name, email, batch, subject } = req.body;
    const created = await Student.create({ name, email: email.toLowerCase(), batch, subject });
    res.json(created);
  } catch (err) {
    res.status(400).json({ error: "Student email already exists or invalid data." });
  }
});

app.delete("/api/students/:email", async (req, res) => {
  try {
    await Student.deleteOne({ email: req.params.email.toLowerCase() });
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/assignments", async (req, res) => {
  try {
    const { batch, subject, title, maxMarks, rawPrompt } = req.body;
    const prompt = `Break down this assignment into 3 to 5 clear sequential tasks (Task 1, Task 2, Task 3...) with mark allocations summing to ${maxMarks}.
Subject: ${subject}
Title: ${title}
Total Marks: ${maxMarks}
Instructions: ${rawPrompt}
Return ONLY valid JSON: { "tasks": ["Task 1 (X Marks): ...", "Task 2 (Y Marks): ..."] }`;

    const aiRes = await callModel([{ text: prompt }]);
    const saved = await Assignment.create({
      assignmentId: "ASG-" + Math.floor(100 + Math.random() * 900),
      batch,
      subject,
      title,
      maxMarks: Number(maxMarks),
      tasks: aiRes.tasks || [rawPrompt]
    });
    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/submissions", async (req, res) => {
  try {
    const {
      assignmentId,
      studentName,
      studentEmail,
      fileName,
      driveLink,
      notes,
      extractedText,
      fileBase64,
      fileMimeType
    } = req.body;

    const asg = await Assignment.findOne({ assignmentId });
    if (!asg) return res.status(404).json({ error: "Assignment not found." });

    const priorSubs = await Submission.find({
      assignmentId,
      studentEmail: { $ne: studentEmail.toLowerCase() }
    });
    const peerContext = priorSubs
      .map(s => `${s.studentName}: ${s.summaryExtract || s.feedback}`)
      .join("\n---\n");

    const evalPrompt = `You are a STRICT forensic academic integrity auditor and grader.
1. FORENSIC AI DETECTION (0 to 100 whole integer): Scrutinize sentence uniformity, generic LLM phrasing, and AI transitions. Be strict. If aiConfidence > 95, you MUST set "marksAwarded" to 0.
2. TASK GRADING & PLAGIARISM CHECK: Grade out of ${asg.maxMarks} marks against the required tasks, and check thematic/copy-paste overlap against PEER SUBMISSIONS (0 to 100 whole integer).

Assignment: ${asg.title} (${asg.subject})
Max Marks: ${asg.maxMarks}
Tasks:
${asg.tasks.join("\n")}

Student Notes: ${notes || "None"}
Drive Link: ${driveLink || "None"}
Peer Submissions:
${peerContext || "None yet"}

Return ONLY valid JSON with WHOLE INTEGERS:
{
  "marksAwarded": 0,
  "aiConfidence": 98,
  "plagiarismScore": 12,
  "summaryExtract": "2-sentence summary of student's work",
  "feedback": "Task-by-task marks breakdown and originality analysis"
}`;

    const parts = [{ text: evalPrompt }];
    if (extractedText) parts.push({ text: "DOCX TEXT:\n" + String(extractedText).slice(0, 14000) });
    if (fileBase64 && fileMimeType) {
      parts.push({ inlineData: { mimeType: fileMimeType, data: fileBase64 } });
    }

    const aiEval = await callModel(parts);
    const aiPct = normalizePct(aiEval.aiConfidence);
    const plagPct = normalizePct(aiEval.plagiarismScore);

    let finalMarks = Math.min(asg.maxMarks, Math.max(0, Number(aiEval.marksAwarded) || 0));
    let finalFeedback = aiEval.feedback || "Evaluated.";

    if (aiPct > STRICT_AI_CUTOFF) {
      finalMarks = 0;
      finalFeedback = `[STRICT POLICY ENFORCED: 0 MARKS] AI-writing confidence was ${aiPct}% (> 95% limit). ` + finalFeedback;
    }

    const record = await Submission.create({
      assignmentId: asg.assignmentId,
      assignmentTitle: asg.title,
      batch: asg.batch,
      subject: asg.subject,
      studentName,
      studentEmail: studentEmail.toLowerCase(),
      fileName: fileName || "Text/Link Submission",
      driveLink,
      maxMarks: asg.maxMarks,
      marksAwarded: finalMarks,
      aiConfidence: aiPct,
      plagiarismScore: plagPct,
      summaryExtract: aiEval.summaryExtract || "",
      feedback: finalFeedback
    });

    res.json(record);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

mongoose
  .connect(MONGO_URI)
  .then(async () => {
    console.log("Connected to MongoDB Atlas");
    await seedInitialData();
    app.listen(PORT, "0.0.0.0", () => console.log(`Server running on port ${PORT}`));
  })
  .catch(err => console.error("MongoDB connection error:", err));