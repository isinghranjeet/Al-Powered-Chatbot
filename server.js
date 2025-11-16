import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import multer from "multer";
import fs from "fs";
import { GoogleGenAI, createUserContent, createPartFromUri } from "@google/genai";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: "50mb" }));
app.use(express.static("public"));

// ✅ Check for API key
if (!process.env.GEMINI_API_KEY) {
  throw new Error("❌ GEMINI_API_KEY not defined in .env file");
}

// ✅ Initialize AI
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

// ✅ File upload setup
const upload = multer({
  dest: "uploads/",
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
});

// ====================================================
// 🔁 Helper: Retry Logic for Overload (503) Errors
// ====================================================
async function generateWithRetry(prompt, model = "gemini-2.5-flash", retries = 3, delay = 2000) {
  for (let i = 0; i < retries; i++) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction:
            "You are PikaBot, a polite and helpful AI assistant that gives clear answers.",
          thinkingConfig: { thinkingBudget: 0 },
        },
      });
      return response.text;
    } catch (error) {
      if (error.status === 503 && i < retries - 1) {
        console.warn(`⚠️ Model overloaded. Retrying in ${delay / 1000}s...`);
        await new Promise((res) => setTimeout(res, delay));
      } else if (error.status === 503 && i === retries - 1) {
        console.warn("⚠️ Switching to backup model gemini-2.0-flash...");
        // Try backup model once
        const backupResponse = await ai.models.generateContent({
          model: "gemini-2.0-flash",
          contents: prompt,
          config: { systemInstruction: "You are PikaBot, an assistant providing quick answers." },
        });
        return backupResponse.text;
      } else {
        throw error;
      }
    }
  }
}

// ====================================================
// 🧠 BASIC TEXT CHAT ENDPOINT
// ====================================================
app.post("/chat", async (req, res) => {
  try {
    const { message } = req.body;
    if (!message) return res.status(400).json({ error: "Message is required" });

    const reply = await generateWithRetry(message);
    res.json({ reply });
  } catch (error) {
    console.error("❌ Chat Error:", error);
    res.status(500).json({
      error:
        error.status === 503
          ? "Gemini model is overloaded. Please try again shortly."
          : "Error generating response.",
    });
  }
});

// ====================================================
// 🧩 MULTI-TURN CHAT (STATEFUL)
// ====================================================
let chatSession = ai.chats.create({
  model: "gemini-2.5-flash",
  history: [
    { role: "model", parts: [{ text: "Hello, I'm PikaBot! How can I help you today?" }] },
  ],
});

app.post("/chat-continue", async (req, res) => {
  try {
    const { message } = req.body;
    if (!message) return res.status(400).json({ error: "Message is required" });

    const response = await chatSession.sendMessage({ message });
    res.json({ reply: response.text });
  } catch (error) {
    console.error("❌ Multi-turn Chat Error:", error);
    res.status(500).json({
      error:
        error.status === 503
          ? "Gemini chat service temporarily overloaded. Try again later."
          : "Error continuing chat.",
    });
  }
});

// ====================================================
// 🖼️ IMAGE ANALYSIS ENDPOINT
// ====================================================
app.post("/analyze-image", upload.single("image"), async (req, res) => {
  try {
    const { prompt } = req.body;
    const filePath = req.file.path;

    const image = await ai.files.upload({ file: filePath });

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [
        createUserContent([
          prompt || "Describe this image in detail.",
          createPartFromUri(image.uri, image.mimeType),
        ]),
      ],
    });

    fs.unlinkSync(filePath);
    res.json({ reply: response.text });
  } catch (error) {
    console.error("❌ Image Analysis Error:", error);
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({
      error:
        error.status === 503
          ? "Image model temporarily unavailable. Try again shortly."
          : "Error analyzing image.",
    });
  }
});

// ====================================================
// 📄 FILE READING ENDPOINT
// ====================================================
app.post("/read-file", upload.single("file"), async (req, res) => {
  try {
    const { prompt } = req.body;
    const filePath = req.file.path;
    const fileContent = fs.readFileSync(filePath, "utf-8");
    const limitedContent = fileContent.substring(0, 30000);

    const reply = await generateWithRetry(
      `${prompt || "Analyze this document"}\n\n${limitedContent}`
    );

    fs.unlinkSync(filePath);
    res.json({ reply });
  } catch (error) {
    console.error("❌ File Reading Error:", error);
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({
      error:
        error.status === 503
          ? "File analysis temporarily unavailable. Try again soon."
          : "Error reading file.",
    });
  }
});

// ====================================================
// 🏠 ROOT ENDPOINT
// ====================================================
app.get("/", (req, res) => {
  res.sendFile("index.html", { root: "./public" });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`🚀 PikaBot (stable) running at http://localhost:${PORT}`);
});
