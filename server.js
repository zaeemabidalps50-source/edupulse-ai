import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import pdfParse from "pdf-parse/lib/pdf-parse.js";

const app = express();
app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "25mb" }));

const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI;
const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();

const TEXT_MODEL = "openai/gpt-oss-120b";
const VISION_MODEL = "meta-llama/llama-4-scout-17b-16e-instruct";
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

function extractJsonObject(rawText) {
  const cleaned = String(rawText || "")
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    return JSON.parse(cleaned.slice(start, end + 1));
  }
  return JSON.parse(cleaned || "{}");
}

async function callGroq({ prompt, imageBase64 = null, imageMimeType = null }) {
  if (!GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is not set in Railway Variables.");
  }

  const isImage = Boolean(imageBase64 && imageMimeType && imageMimeType.startsWith("image/"));
  const model = isImage ? VISION_MODEL : TEXT_MODEL;

  const userContent = isImage
    ? [
        { type: "text", text: prompt },
        {
          type: "image_url",
          image_url: { url: `data:${imageMimeType};base64,${imageBase64}` }
        }
      ]
    : prompt;

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content: "You are a precise academic evaluator. Output strictly valid JSON with no markdown or extra commentary."
        },
        {
          role: "user",
          content: userContent
        }
      ],
      temperature: 0.15,
      response_format: { type: "json_object" }
    })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || "Groq API request failed.");
  }

  const rawText = data?.choices?.[0]?.message?.content || "{}";
  return extractJsonObject(rawText);
}

// ==========================================
// API ROUTES
// ==========================================
app.get("/", (req, res) => {
  res.json({
    status: "EduPulse AI Backend (Groq + MongoDB Sync) Active",
    textModel: TEXT_MODEL,
    visionModel: VISION_MODEL
  });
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

    const aiRes = await callGroq({ prompt });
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

    let documentText = extractedText ? String(extractedText) : "";

    if (fileBase64 && fileMimeType === "application/pdf") {
      try {
        const pdfBuffer = Buffer.from(fileBase64, "base64");
        const parsedPdf = await pdfParse(pdfBuffer);
        documentText += "\n" + (parsedPdf.text || "");
      } catch (pdfErr) {
        documentText += "\n[Note: Uploaded PDF could not be text-parsed; evaluate notes/link.]";
      }
    }

    const evalPrompt = `You are a STRICT forensic academic integrity auditor and grader.
1. FORENSIC AI DETECTION (0 to 100 whole integer): Scrutinize sentence uniformity, generic LLM phrasing, and AI transitions. Be strict. If aiConfidence > 95, you MUST set "marksAwarded" to 0.
2. TASK GRADING & PLAGIARISM CHECK: Grade out of ${asg.maxMarks} marks against the required tasks, and check thematic/copy-paste overlap against PEER SUBMISSIONS (0 to 100 whole integer).

Assignment: ${asg.title} (${asg.subject})
Max Marks: ${asg.maxMarks}
Tasks:
${asg.tasks.join("\n")}

Student Notes: ${notes || "None"}
Drive Link: ${driveLink || "None"}
Attached Document Text:
${documentText ? documentText.slice(0, 14000) : "None (check attached image if provided)"}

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

    const aiEval = await callGroq({
      prompt: evalPrompt,
      imageBase64: fileMimeType?.startsWith("image/") ? fileBase64 : null,
      imageMimeType: fileMimeType?.startsWith("image/") ? fileMimeType : null
    });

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