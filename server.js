require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");
const { OpenAI } = require("openai");

const app = express();
app.use(cors());
app.use(express.json());

// MongoDB Connection
mongoose
  .connect(process.env.MONGODB_URI || "mongodb://localhost:27017/rizeos", {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  })
  .then(() => console.log("Connected to MongoDB"))
  .catch((err) => {
    console.error("MongoDB connection error:", err);
    process.exit(1);
  });

// Schemas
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
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Auth Middleware
const authenticate = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(" ")[1];
    if (!token) {
      return res.status(401).json({ message: "No token provided" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET || "secret");
    req.user = await User.findById(decoded.id);
    if (!req.user) {
      return res.status(401).json({ message: "User not found" });
    }
    next();
  } catch (err) {
    res.status(401).json({ message: "Invalid token" });
  }
};

// Routes
app.post("/api/register", async (req, res) => {
  try {
    const { email, password, name } = req.body;
    
    if (!email || !password || !name) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: "Email already exists" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = new User({ email, password: hashedPassword, name });
    await user.save();
    
    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET || "secret",
      { expiresIn: "7d" }
    );
    
    res.json({ token, user: { id: user._id, email: user.email, name: user.name } });
  } catch (err) {
    console.error("Registration error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    
    if (!email || !password) {
      return res.status(400).json({ message: "Email and password required" });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ message: "Invalid credentials" });
    }

    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) {
      return res.status(400).json({ message: "Invalid credentials" });
    }

    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET || "secret",
      { expiresIn: "7d" }
    );
    
    res.json({ 
      token, 
      user: { 
        id: user._id, 
        email: user.email, 
        name: user.name,
        skills: user.skills,
        walletAddress: user.walletAddress
      } 
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

app.put("/api/profile", authenticate, async (req, res) => {
  try {
    const { name, bio, linkedin, skills, walletAddress } = req.body;
    
    const updateData = {};
    if (name) updateData.name = name;
    if (bio) updateData.bio = bio;
    if (linkedin) updateData.linkedin = linkedin;
    if (skills) updateData.skills = skills;
    if (walletAddress) updateData.walletAddress = walletAddress;

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      updateData,
      { new: true, runValidators: true }
    );
    
    res.json(updatedUser);
  } catch (err) {
    console.error("Profile update error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

app.post("/api/extract-skills", authenticate, async (req, res) => {
  try {
    const { bio } = req.body;
    
    if (!bio || bio.length < 10) {
      return res.status(400).json({ message: "Bio must be at least 10 characters" });
    }

    const response = await openai.completions.create({
      model: "text-davinci-003",
      prompt: `Extract technical skills from this bio: "${bio}". Return as comma-separated values.`,
      max_tokens: 100,
      temperature: 0.3,
    });
    
    const skillsText = response.choices[0].text.trim();
    const skills = skillsText.split(",")
      .map(s => s.trim())
      .filter(s => s.length > 0);
      
    res.json({ skills });
  } catch (err) {
    console.error("Skill extraction error:", err);
    res.status(500).json({ 
      message: "Failed to extract skills",
      error: err.message 
    });
  }
});

app.post("/api/jobs", authenticate, async (req, res) => {
  try {
    const { title, description, skills, budget, transactionHash } = req.body;
    
    if (!title || !description || !skills || !Array.isArray(skills)) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    const job = new Job({
      title,
      description,
      skills,
      budget: budget || 0,
      postedBy: req.user._id,
      transactionHash,
    });
    
    await job.save();
    res.status(201).json(job);
  } catch (err) {
    console.error("Job creation error:", err);
    res.status(500).json({ message: "Failed to create job" });
  }
});

app.get("/api/jobs", async (req, res) => {
  try {
    const { skill } = req.query;
    const query = skill ? { skills: { $in: [skill] } } : {};
    
    const jobs = await Job.find(query)
      .populate("postedBy", "name email")
      .sort({ createdAt: -1 });
      
    res.json(jobs);
  } catch (err) {
    console.error("Jobs fetch error:", err);
    res.status(500).json({ message: "Failed to fetch jobs" });
  }
});

app.post("/api/match-jobs", authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const jobs = await Job.find();
    
    const matchedJobs = jobs.map((job) => {
      const commonSkills = job.skills.filter(skill => 
        user.skills.includes(skill)
      ).length;
      
      const matchScore = job.skills.length > 0 
        ? Math.round((commonSkills / job.skills.length) * 100)
        : 0;
        
      return { 
        ...job.toObject(), 
        matchScore,
        commonSkills 
      };
    }).sort((a, b) => b.matchScore - a.matchScore);
    
    res.json(matchedJobs);
  } catch (err) {
    console.error("Job matching error:", err);
    res.status(500).json({ message: "Failed to match jobs" });
  }
});

app.post("/api/advanced-match", authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user || !user.bio) {
      return res.status(400).json({ message: "User bio required" });
    }

    const jobs = await Job.find();
    if (jobs.length === 0) {
      return res.json([]);
    }

    // Get embedding for user bio
    const userEmbeddingResponse = await openai.embeddings.create({
      model: "text-embedding-ada-002",
      input: user.bio,
    });
    
    const userEmbedding = userEmbeddingResponse.data[0].embedding;

    // Process jobs in batches to avoid rate limiting
    const batchSize = 5;
    const matchedJobs = [];
    
    for (let i = 0; i < jobs.length; i += batchSize) {
      const batch = jobs.slice(i, i + batchSize);
      
      const batchResults = await Promise.all(batch.map(async (job) => {
        try {
          const jobEmbeddingResponse = await openai.embeddings.create({
            model: "text-embedding-ada-002",
            input: job.description,
          });
          
          const jobEmbedding = jobEmbeddingResponse.data[0].embedding;
          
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
          
          const similarity = userMagnitude && jobMagnitude 
            ? dotProduct / (userMagnitude * jobMagnitude)
            : 0;
            
          const matchScore = Math.round(similarity * 100);
          
          return {
            ...job.toObject(),
            matchScore,
            skillsMatch: job.skills.filter(skill => user.skills.includes(skill))
          };
        } catch (err) {
          console.error(`Error processing job ${job._id}:`, err);
          return null;
        }
      }));
      
      matchedJobs.push(...batchResults.filter(job => job !== null));
    }
    
    // Sort by match score
    matchedJobs.sort((a, b) => b.matchScore - a.matchScore);
    
    res.json(matchedJobs);
  } catch (err) {
    console.error("Advanced matching error:", err);
    res.status(500).json({ 
      message: "Failed to perform advanced matching",
      error: err.message 
    });
  }
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ message: "Internal server error" });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`MongoDB URI: ${process.env.MONGODB_URI ? "Configured" : "Using local"}`);
  console.log(`OpenAI API: ${process.env.OPENAI_API_KEY ? "Configured" : "Not configured"}`);
});
