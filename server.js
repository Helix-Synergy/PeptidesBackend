require('dotenv').config();
const connectDB = require('./config/db');

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

// Import route handlers
const contactRoutes = require('./routes/contact');
const studentRoutes = require('./routes/studentRegistration');
const facultyRoutes = require('./routes/facultyRegistration');
const memberRoutes = require('./routes/becomeMember');
const collaborateRoute = require('./routes/collaborate');
const paymentRoutes = require('./routes/payment');
const visitorRoute = require('./routes/visitorRoute');

const app = express();
const PORT = process.env.PORT || 5000;

// Create 'uploads' directory if it doesn't exist
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

// Middleware
const configuredOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
const allowedOrigins = new Set(configuredOrigins);
if (process.env.NODE_ENV !== 'production') {
    ['http://localhost:3000', 'http://localhost:5173', 'http://127.0.0.1:3000']
        .forEach((origin) => allowedOrigins.add(origin));
}
app.use(cors({
    origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) return callback(null, true);
        return callback(new Error('Origin is not allowed by CORS'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-key'],
    credentials: true
}));
app.use(express.json({
    verify: (req, res, buf) => {
        req.rawBody = buf;
    }
}));
app.use(express.urlencoded({ extended: true }));

// Serve uploaded files statically
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Route handlers for each form
app.use('/api/contact', contactRoutes);
app.use('/api/register-student', studentRoutes);
app.use('/api/register-faculty', facultyRoutes);
app.use('/api/become-member', memberRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/visitors', visitorRoute);
app.use('/api', collaborateRoute);
app.get("/", (req, res) => res.send("Backend is alive!"));


// Start only after MongoDB is ready.
async function startServer() {
    try {
        if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not configured');
        await connectDB();
        app.listen(PORT, () => {
            console.log(`Server is listening on port ${PORT}`);
        });
    } catch (error) {
        console.error('Startup failed:', error.message);
        process.exit(1);
    }
}
startServer();
