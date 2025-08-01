require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");
const { Configuration, OpenAIApi } = require("openai");

const app = express();
app.use(cors());
app.use(express.json());

// MongoDB Connection
mongoose
  .connect(process.env.MONGODB_URI || "mongodb://localhost:27017/rizeos")
  .then(() => console.log("Connected to MongoDB"))
  .catch((err) => console.error("MongoDB connection error:", err));

// User Schema
const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  name: String,
  bio: String,
  linkedin: String,
  skills: [String],
  walletAddress: String,
});

const jobSchema = new mongoose.Schema({
  title: { type: String, required: true },
  description: { type: String, required: true },
  skills: [String],
  budget: Number,
  postedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  transactionHash: String,
});

const User = mongoose.model("User", userSchema);
const Job = mongoose.model("Job", jobSchema);

// OpenAI Configuration
const configuration = new Configuration({
  apiKey: process.env.OPENAI_API_KEY,
});
const openai = new OpenAIApi(configuration);

// Auth Middleware
const authenticate = async (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ message: "No token provided" });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || "secret");
    req.user = await User.findById(decoded.id);
    next();
  } catch (err) {
    res.status(401).json({ message: "Invalid token" });
  }
};

// Routes
app.post("/api/register", async (req, res) => {
  try {
    const { email, password, name } = req.body;
    const hashedPassword = await bcrypt.hash(password, 10);
    const user = new User({ email, password: hashedPassword, name });
    await user.save();
    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET || "secret"
    );
    res.json({ token });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user) return res.status(400).json({ message: "User not found" });

    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword)
      return res.status(400).json({ message: "Invalid password" });

    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET || "secret"
    );
    res.json({ token });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.put("/api/profile", authenticate, async (req, res) => {
  try {
    const { name, bio, linkedin, skills, walletAddress } = req.body;
    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { name, bio, linkedin, skills, walletAddress },
      { new: true }
    );
    res.json(updatedUser);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.post("/api/extract-skills", authenticate, async (req, res) => {
  try {
    const { bio } = req.body;
    const response = await openai.createCompletion({
      model: "text-davinci-003",
      prompt: `Extract technical skills from this bio: "${bio}". Return as comma-separated values.`,
      max_tokens: 100,
      temperature: 0.3,
    });
    const skills = response.data.choices[0].text
      .trim()
      .split(",")
      .map((s) => s.trim());
    res.json({ skills });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.post("/api/jobs", authenticate, async (req, res) => {
  try {
    const { title, description, skills, budget, transactionHash } = req.body;
    const job = new Job({
      title,
      description,
      skills,
      budget,
      postedBy: req.user._id,
      transactionHash,
    });
    await job.save();
    res.json(job);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.get("/api/jobs", async (req, res) => {
  try {
    const { skill } = req.query;
    const query = skill ? { skills: { $in: [skill] } } : {};
    const jobs = await Job.find(query).populate("postedBy", "name");
    res.json(jobs);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.post("/api/match-jobs", authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    const jobs = await Job.find();

    // Simple matching algorithm (can be enhanced with OpenAI embeddings)
    const matchedJobs = jobs
      .map((job) => {
        const commonSkills = job.skills.filter((skill) =>
          user.skills.includes(skill)
        ).length;
        const matchScore = (commonSkills / job.skills.length) * 100;
        return { ...job.toObject(), matchScore };
      })
      .sort((a, b) => b.matchScore - a.matchScore);

    res.json(matchedJobs);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.post("/api/advanced-match", authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    const jobs = await Job.find();

    // Get embeddings for user bio
    const userBioEmbedding = await openai.createEmbedding({
      model: "text-embedding-ada-002",
      input: user.bio || "",
    });

    const userEmbedding = userBioEmbedding.data.data[0].embedding;

    // Match jobs
    const matchedJobs = await Promise.all(
      jobs.map(async (job) => {
        // Get embedding for job description
        const jobDescEmbedding = await openai.createEmbedding({
          model: "text-embedding-ada-002",
          input: job.description,
        });

        const jobEmbedding = jobDescEmbedding.data.data[0].embedding;

        // Calculate cosine similarity
        let dotProduct = 0;
        let userMagnitude = 0;
        let jobMagnitude = 0;

        for (let i = 0; i < userEmbedding.length; i++) {
          dotProduct += userEmbedding[i] * jobEmbedding[i];
          userMagnitude += userEmbedding[i] * userEmbedding[i];
          jobMagnitude += jobEmbedding[i] * jobEmbedding[i];
        }

        userMagnitude = Math.sqrt(userMagnitude);
        jobMagnitude = Math.sqrt(jobMagnitude);

        const similarity = dotProduct / (userMagnitude * jobMagnitude);
        const matchScore = Math.round(similarity * 100);

        return {
          ...job.toObject(),
          matchScore,
          skillsMatch: job.skills.filter((skill) =>
            user.skills.includes(skill)
          ),
        };
      })
    );

    // Sort by match score
    matchedJobs.sort((a, b) => b.matchScore - a.matchScore);

    res.json(matchedJobs);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
