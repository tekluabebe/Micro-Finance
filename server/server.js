require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const nodemailer = require("nodemailer");
const passport = require("passport");
const GoogleStrategy = require("passport-google-oauth20").Strategy;
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require("@simplewebauthn/server");

const app = express();

app.use(cors());
app.use(express.json());

app.use(express.urlencoded({ extended: true }));

//app.use("/api/reports", reportsRoutes);
// =======================
// CONNECT TO MONGODB
// =======================
// =======================
// CONNECT TO MONGODB ATLAS
// =======================
// <db_password> በሚለው ቦታ የአንተን ዳታቤዝ ፓስወርድ መተካት እንዳትረሳ!
const ATLAS_URI = "mongodb+srv://myproject:%25TGBnhy6@cluster0.kzx9prr.mongodb.net/microfinance?retryWrites=true&w=majority&appName=Cluster0";

mongoose.connect(ATLAS_URI)
.then(() => console.log("MongoDB Atlas Connected ✅"))
.catch((err) => console.error("MongoDB Connection Error ❌:", err));

// =======================
// EMPLOYEE SCHEMA
// =======================
const SYSTEM_ROLES = [
  "member",
  "admin",
  "loan officer",
  "loan manager",
  "vice loan manager",
  "accountant",
  "treasurer",
];
const SYSTEM_STAFF_ROLES = SYSTEM_ROLES.filter((role) => role !== "member");

const employeeSchema = new mongoose.Schema({
  memberId: { type: String, required: true, unique: true },
  category: { type: String, required: true },
  age: Number,
  birthDate: Date,
  firstName: String,
  lastName: String,
  gender: String,
  phone: String,
  maritalStatus: String,
  role: {
    type: String,
    enum: SYSTEM_ROLES,
    default: "member",
  },
  password: String,
  passkeyRegistrationChallenge: String,
  passkeyAuthenticationChallenge: String,

  passkeys: [{
    credentialID: { type: String, required: true },
    publicKey: { type: Buffer, required: true },
    counter: { type: Number, default: 0 },
    transports: [String],
  }],

  // 🔥 ADD THESE SAVINGS FIELDS
  totalSaving: { type: Number, default: 0 },
  normalSaving: { type: Number, default: 0 },
  voluntarySaving: { type: Number, default: 0 },

  wifeName: String,
  wifeFatherName: String,
  wifeMotherName: String,

  husbandName: String,
  husbandFatherName: String,
  husbandMotherName: String,

  fatherName: String,
  motherName: String,

  brothers: [String],
  sisters: [String],
  children: [String]

}, { timestamps: true });

const Employee = mongoose.model(
  "Employee",
  employeeSchema
);

const userPreferenceSchema = new mongoose.Schema({
  employeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee",
    required: true,
    unique: true,
  },
  language: {
    type: String,
    enum: ["English", "Amharic", "Oromiffa", "Tigrigna"],
    default: "English",
  },
  darkMode: { type: Boolean, default: false },
  emailNotification: { type: Boolean, default: true },
  loanNotification: { type: Boolean, default: true },
  passwordNotification: { type: Boolean, default: true },
  withdrawalNotification: { type: Boolean, default: true },
}, { timestamps: true });

const UserPreference = mongoose.model("UserPreference", userPreferenceSchema);

const systemSettingSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  monthlyLatePenalty: { type: Number, min: 0, default: 50 },
}, { timestamps: true });

const SystemSetting = mongoose.model("SystemSetting", systemSettingSchema);

const auditLogSchema = new mongoose.Schema({
  actorId: { type: String, default: null, index: true },
  actorMemberId: { type: String, default: null },
  actorRole: { type: String, default: "anonymous" },
  method: { type: String, required: true },
  path: { type: String, required: true },
  statusCode: { type: Number, required: true },
}, { timestamps: true });

const AuditLog = mongoose.model("AuditLog", auditLogSchema);

const webAuthnRpID = process.env.WEBAUTHN_RP_ID || "localhost";
const webAuthnOrigin = process.env.CLIENT_URL || "http://localhost:3000";
const createMemberToken = (user) => jwt.sign({
  id: user._id,
  memberId: user.memberId,
  role: user.role,
  type: "member",
}, process.env.JWT_SECRET, { expiresIn: "7d" });

const memberResponse = (user) => ({
  memberId: user.memberId,
  fullName: `${user.firstName || ""} ${user.lastName || ""}`.trim(),
  role: user.role,
  userRole: user.role,
});

const requireSystemAccount = (allowedRoles = SYSTEM_ROLES) => (req, res, next) => {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) {
    return res.status(401).json({ message: "Authentication required" });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }
    console.error("System authentication failed:", err);
    return res.status(500).json({ message: "Authentication failed" });
  }

  const role = String(decoded.role || "").trim().toLowerCase();
  if (decoded.type !== "member" || !allowedRoles.includes(role)) {
    return res.status(403).json({ message: "Account access required" });
  }

  req.systemAccount = { ...decoded, role };
  return next();
};

app.use((req, res, next) => {
  if (
    req.method === "GET" ||
    req.method === "HEAD" ||
    req.method === "OPTIONS" ||
    !req.path.startsWith("/api/") ||
    req.path === "/api/auth/login" ||
    req.path.startsWith("/api/auth/passkey/") ||
    req.path.startsWith("/api/support/")
  ) {
    return next();
  }

  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  let actor = null;
  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded.type === "member") {
        actor = {
          actorId: String(decoded.id || ""),
          actorMemberId: String(decoded.memberId || ""),
          actorRole: String(decoded.role || "unknown").trim().toLowerCase(),
        };
      }
    } catch (err) {
      if (err.name !== "JsonWebTokenError" && err.name !== "TokenExpiredError") {
        console.error("Audit actor resolution failed:", err);
      }
    }
  }

  res.on("finish", () => {
    if (res.statusCode < 200 || res.statusCode >= 400) return;
    const path = req.originalUrl.split("?")[0];
    AuditLog.create({
      ...(actor || {}),
      method: req.method,
      path,
      statusCode: res.statusCode,
    }).catch((err) => console.error("Activity audit write failed:", err));
  });

  return next();
});

app.get("/api/audit-logs", requireSystemAccount(), async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const query = req.systemAccount.role === "admin"
      ? {}
      : { actorId: String(req.systemAccount.id) };
    const [logs, total] = await Promise.all([
      AuditLog.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      AuditLog.countDocuments(query),
    ]);

    return res.json({ logs, page, limit, total });
  } catch (err) {
    console.error("Activity history fetch failed:", err);
    return res.status(500).json({ message: "Could not load activity history" });
  }
});


// =======================
// PASSWORD RESET REQUEST
// =======================
const passwordResetRequestSchema = new mongoose.Schema({
  employeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee",
    required: true
  },

  memberId: {
    type: String,
    required: true
  },

  fullName: String,

  status: {
    type: String,
    enum: ["pending", "approved", "rejected"],
    default: "pending"
  },

  requestedAt: {
    type: Date,
    default: Date.now
  },
  isRead: {
  type: Boolean,
  default: false
},

}, { timestamps: true });

const PasswordResetRequest = mongoose.model(
  "PasswordResetRequest",
  passwordResetRequestSchema
);

// =======================
// DEPOSIT SCHEMA
// =======================
const depositSchema = new mongoose.Schema({
  employeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee",
    required: true
  },
  memberId: String,  // 🔥 Add this field for easier lookups
  month: String,
  year: String,
  normalSaving: { type: Number, default: 0 },
  voluntarySaving: { type: Number, default: 0 },
  sharedPurchase: { type: Number, default: 0 },
  registrationFee: { type: Number, default: 0 },
  latePenalty: { type: Number, default: 0 },
  depositForPurchase: { type: Number, default: 0 }
}, { timestamps: true });

const Deposit = mongoose.model("Deposit", depositSchema);

// =======================
// REGISTRATION FEE SCHEMA
// =======================
const registrationFeeSchema = new mongoose.Schema({

  employeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee"
  },

  amount: {
    type: Number,
    default: 0
  },

  month: String,

  year: String

}, { timestamps: true });

const RegistrationFee = mongoose.model(
  "RegistrationFee",
  registrationFeeSchema
);

// =======================
// LATE PENALTY SCHEMA
// =======================
const latePenaltySchema = new mongoose.Schema({

  employeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee"
  },

  amount: {
    type: Number,
    default: 0
  },

  month: String,

  year: String

}, { timestamps: true });

const LatePenalty = mongoose.model(
  "LatePenalty",
  latePenaltySchema
);

// =======================
// WITHDRAWAL SCHEMA
// =======================
const withdrawalSchema = new mongoose.Schema({

  employeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee",
    required: true
  },

  fullName: String,

  totalSaving: Number,

  reason: String,

  isRead: {
    type: Boolean,
    default: false
  },

  status: {
    type: String,
    enum: ["pending", "approved", "rejected"],
    default: "pending"
  }

}, { timestamps: true });

const Withdrawal = mongoose.model(
  "Withdrawal",
  withdrawalSchema
);

// =======================
// TERMINATED SCHEMA
// =======================
const terminatedSchema = new mongoose.Schema({
  memberId: String,
  category: String,

  firstName: String,
  lastName: String,
  fullName: String,

  gender: String,
  birthDate: Date,
  age: Number,

  phone: String,
  maritalStatus: String,
  role: String,
  password: String,

  // 🔥 ADD THESE SAVINGS FIELDS
  totalSaving: { type: Number, default: 0 },
  normalSaving: { type: Number, default: 0 },
  voluntarySaving: { type: Number, default: 0 },

  fatherName: String,
  motherName: String,

  wifeName: String,
  wifeFatherName: String,
  wifeMotherName: String,

  husbandName: String,
  husbandFatherName: String,
  husbandMotherName: String,

  brothers: [String],
  sisters: [String],
  children: [String],

  reason: String,
  terminatedAt: Date
});
const Terminated = mongoose.model(
  "Terminated",
  terminatedSchema
);

// =======================
// LOAN SCHEMA
// =======================
const loanSchema = new mongoose.Schema({
  employeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee",
    required: true
  },

  principalAmount: {
    type: Number,
    required: true
  },

  interestRate: {
    type: Number,
    default: 0
  },

  totalAmount: {
    type: Number,
    required: true
  },

  loanType: String,
  durationMonths: String,
  monthlyInstallment: Number,
  loanStartDate: Date,
  paymentStartDate: Date,
  loanEndDate: Date,

  guarantors: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee"
  }],

  externalGuarantors: [{
    fullName: String,
    phone: String,
    digitalId: { type: String, select: false }
  }],

  isRead: {
    type: Boolean,
    default: false
  },

  status: {
    type: String,
    enum: ["pending", "approved", "rejected", "completed"],
    default: "pending"
  },

  loanOfficerStatus: {
    type: String,
    enum: ["pending", "approved", "rejected"],
    default: "pending"
  },

  loanManagerStatus: {
    type: String,
    enum: ["pending", "approved", "rejected"],
    default: "pending"
  },

  approvalStage: {
    type: String,
    enum: ["awaiting_loan_officer", "awaiting_loan_manager", "approved", "rejected"],
    default: "awaiting_loan_officer"
  },

  remainingAmount: {
    type: Number,
    required: true
  }

}, { timestamps: true });

const Loan = mongoose.model("Loan", loanSchema);

const addMonthsClamped = (date, months) => {
  const result = new Date(date);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + months);
  const lastDay = new Date(
    result.getFullYear(),
    result.getMonth() + 1,
    0
  ).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
};

const sanitizeLoanResponse = (loan) => {
  if (!loan) return loan;
  const loanData = loan.toObject();
  loanData.externalGuarantors?.forEach((guarantor) => {
    delete guarantor.digitalId;
  });
  return loanData;
};

const sanitizeLoanNotificationResponse = (loan) => {
  if (!loan) return loan;
  return loan.toObject();
};

const loanManagerVisibleQuery = () => ({
  $or: [
    { loanOfficerStatus: "approved" },
    { approvalStage: "awaiting_loan_manager" },
  ],
});

// =======================
// LOAN PAYMENT SCHEMA
// =======================
const loanPaymentSchema = new mongoose.Schema({
  loanId: { type: mongoose.Schema.Types.ObjectId, ref: "Loan", required: true },
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: "Employee", required: true },
  
  // አዲስ የተጨመሩ መስኮች
  monthYear: { type: String, required: true }, // ለምሳሌ "May 2026"
  amountPaid: Number,      // የተከፈለ Principal
  interestPaid: Number,    // የተከፈለ የወለድ ድርሻ
  penalty: { type: Number, default: 0 },
  totalPaid: Number        // (amountPaid + interestPaid + penalty)
}, { timestamps: true });

const LoanPayment = mongoose.model(
  "LoanPayment",
  loanPaymentSchema
);


const supportUserSchema = new mongoose.Schema(
  {
    name: String,
    email: { type: String, required: true, unique: true, lowercase: true },
    password: String,
    googleId: String,
    provider: {
      type: String,
      enum: ["local", "google"],
      default: "local",
    },
  },
  { timestamps: true }
);

const SupportUser = mongoose.model("SupportUser", supportUserSchema);

const supportRequestSchema = new mongoose.Schema(
  {
    supportUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SupportUser",
      required: true,
    },
    senderEmail: { type: String, required: true },
    recipientEmail: { type: String, required: true },
    question: { type: String, required: true },
    status: {
      type: String,
      enum: ["pending", "resolved"],
      default: "pending",
    },
  },
  { timestamps: true }
);

const SupportRequest = mongoose.model(
  "SupportRequest",
  supportRequestSchema
);

// Add this after supportRequestSchema

const supportResponseSchema = new mongoose.Schema(
  {
    supportRequestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SupportRequest",
      required: true,
    },
    supportUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SupportUser",
      required: true,
    },
    senderEmail: { type: String, required: true },
    recipientEmail: { type: String, required: true },
    originalQuestion: { type: String, required: true },
    response: { type: String, required: true },
    isRead: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["pending", "resolved"],
      default: "pending",
    },
  },
  { timestamps: true }
);

const SupportResponse = mongoose.model(
  "SupportResponse",
  supportResponseSchema
);

const employeeHelpRequestSchema = new mongoose.Schema({
  senderEmployeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee",
    required: true,
    index: true,
  },
  recipientEmployeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Employee",
    required: true,
    index: true,
  },
  question: { type: String, required: true, trim: true },
  response: { type: String, default: "" },
  recipientReadAt: { type: Date, default: null },
  senderReadAt: { type: Date, default: Date.now },
  status: {
    type: String,
    enum: ["pending", "responded"],
    default: "pending",
    index: true,
  },
}, { timestamps: true });

const EmployeeHelpRequest = mongoose.model(
  "EmployeeHelpRequest",
  employeeHelpRequestSchema
);

app.get("/api/help/employees", requireSystemAccount(), async (req, res) => {
  try {
    const employees = await Employee.find({
      _id: { $ne: req.systemAccount.id },
    })
      .select("firstName lastName memberId role")
      .sort({ firstName: 1, lastName: 1 });
    res.json(employees);
  } catch (err) {
    console.error("Help employee lookup failed:", err);
    res.status(500).json({ message: "Unable to load employees for support." });
  }
});

app.get("/api/help/requests/inbox/count", requireSystemAccount(), async (req, res) => {
  try {
    const [incomingCount, responseCount] = await Promise.all([
      EmployeeHelpRequest.countDocuments({
        recipientEmployeeId: req.systemAccount.id,
        recipientReadAt: null,
      }),
      EmployeeHelpRequest.countDocuments({
        senderEmployeeId: req.systemAccount.id,
        senderReadAt: null,
        status: "responded",
      }),
    ]);
    const count = incomingCount + responseCount;
    res.json({ count });
  } catch (err) {
    console.error("Help request count failed:", err);
    res.status(500).json({ message: "Unable to load support notifications." });
  }
});

app.get("/api/help/requests/inbox", requireSystemAccount(), async (req, res) => {
  try {
    const requests = await EmployeeHelpRequest.find({
      recipientEmployeeId: req.systemAccount.id,
    })
      .populate("senderEmployeeId", "firstName lastName memberId role")
      .sort({ createdAt: -1 });
    res.json(requests);
  } catch (err) {
    console.error("Help request inbox lookup failed:", err);
    res.status(500).json({ message: "Unable to load support requests." });
  }
});

app.put("/api/help/requests/read-all", requireSystemAccount(), async (req, res) => {
  try {
    const now = new Date();
    const box = req.body.box;
    let result;
    if (box === "inbox") {
      result = await EmployeeHelpRequest.updateMany(
        { recipientEmployeeId: req.systemAccount.id, recipientReadAt: null },
        { $set: { recipientReadAt: now } },
      );
    } else if (box === "sent") {
      result = await EmployeeHelpRequest.updateMany(
        {
          senderEmployeeId: req.systemAccount.id,
          senderReadAt: null,
          status: "responded",
        },
        { $set: { senderReadAt: now } },
      );
    } else {
      return res.status(400).json({ message: "Select a valid support notification list." });
    }

    res.json({ modifiedCount: result.modifiedCount });
  } catch (err) {
    console.error("Mark all support notifications read failed:", err);
    res.status(500).json({ message: "Unable to mark support notifications as read." });
  }
});

app.put("/api/help/requests/:id/read", requireSystemAccount(), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: "Support request not found." });
    }

    const request = await EmployeeHelpRequest.findOne({
      _id: req.params.id,
      $or: [
        { recipientEmployeeId: req.systemAccount.id },
        { senderEmployeeId: req.systemAccount.id },
      ],
    });
    if (!request) {
      return res.status(404).json({ message: "Support request not found." });
    }

    if (String(request.recipientEmployeeId) === String(req.systemAccount.id)) {
      request.recipientReadAt = new Date();
    } else if (request.status === "responded") {
      request.senderReadAt = new Date();
    }
    await request.save();
    res.json(request);
  } catch (err) {
    console.error("Mark support notification read failed:", err);
    res.status(500).json({ message: "Unable to mark support notification as read." });
  }
});

app.get("/api/help/requests/sent", requireSystemAccount(), async (req, res) => {
  try {
    const requests = await EmployeeHelpRequest.find({
      senderEmployeeId: req.systemAccount.id,
    })
      .populate("recipientEmployeeId", "firstName lastName memberId role")
      .sort({ createdAt: -1 });
    res.json(requests);
  } catch (err) {
    console.error("Sent help request lookup failed:", err);
    res.status(500).json({ message: "Unable to load your support requests." });
  }
});

app.post("/api/help/requests", requireSystemAccount(), async (req, res) => {
  try {
    const recipientEmployeeId = String(req.body.recipientEmployeeId || "").trim();
    const question = String(req.body.question || "").trim();
    if (!mongoose.isValidObjectId(recipientEmployeeId) || !question) {
      return res.status(400).json({ message: "Select an employee and enter your question." });
    }

    if (recipientEmployeeId === String(req.systemAccount.id)) {
      return res.status(400).json({ message: "Choose another employee to receive your request." });
    }

    const [sender, recipient] = await Promise.all([
      Employee.findById(req.systemAccount.id).select("_id"),
      Employee.findById(recipientEmployeeId).select("_id"),
    ]);
    if (!sender || !recipient) {
      return res.status(400).json({ message: "The selected employee is no longer available." });
    }

    const request = await EmployeeHelpRequest.create({
      senderEmployeeId: sender._id,
      recipientEmployeeId: recipient._id,
      question,
    });
    res.status(201).json(request);
  } catch (err) {
    console.error("Help request creation failed:", err);
    res.status(500).json({ message: "Unable to send the support request." });
  }
});

app.post("/api/help/requests/:id/respond", requireSystemAccount(), async (req, res) => {
  try {
    const response = String(req.body.response || "").trim();
    if (!response) {
      return res.status(400).json({ message: "Enter a response before sending." });
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: "Support request not found or already answered." });
    }

    const request = await EmployeeHelpRequest.findOneAndUpdate(
      {
        _id: req.params.id,
        recipientEmployeeId: req.systemAccount.id,
        status: "pending",
      },
      {
        $set: {
          response,
          status: "responded",
          recipientReadAt: new Date(),
          senderReadAt: null,
        },
      },
      { new: true, runValidators: true },
    );
    if (!request) {
      return res.status(404).json({ message: "Support request not found or already answered." });
    }
    res.json(request);
  } catch (err) {
    console.error("Help request response failed:", err);
    res.status(500).json({ message: "Unable to send the support response." });
  }
});

// ==========================================
// GET ALL SUPPORT REQUESTS (For Admin)
// ==========================================
// ==========================================
// GET ALL SUPPORT REQUESTS (For Admin) - SHOW ONLY PENDING
// ==========================================
// ==========================================
// GET ALL SUPPORT REQUESTS (For Admin)
// ==========================================
app.get("/api/support/requests/admin/all", async (req, res) => {
  try {
    // 🔥 Only fetch requests that haven't been responded to yet
    const requests = await SupportRequest.find({
      status: "pending"  // Only show requests without responses
    })
      .populate("supportUserId")
      .sort({ createdAt: -1 });

    console.log("Fetched pending requests:", requests.length);
    res.json(requests);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ==========================================
// GET SUPPORT REQUEST COUNT (For Admin)
// ==========================================
app.get("/api/support/requests/unread-count", async (req, res) => {
  try {
    const count = await SupportRequest.countDocuments({
      status: "pending",
    });
    res.json({ count });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ==========================================
// SEND SUPPORT RESPONSE (Admin Response)
// ==========================================

app.post("/api/support/responses", async (req, res) => {
  try {
    const { supportRequestId, response } = req.body;

    const request = await SupportRequest.findById(supportRequestId);

    if (!request) {
      return res.status(404).json({
        message: "Support request not found",
      });
    }

    // Create response
    const supportResponse = await SupportResponse.create({
      supportRequestId,
      supportUserId: request.supportUserId,
      senderEmail: request.senderEmail,
      recipientEmail: request.recipientEmail,
      originalQuestion: request.question,
      response: response.trim(),
      status: "pending",
    });

    // 🔥 Update original request status to "resolved"
    request.status = "resolved";
    await request.save();

    console.log("✅ Request status updated to resolved:", request._id);

    // Try to send email response
    try {
      await mailTransporter.sendMail({
        from: `"Microfinance Support" <${process.env.SMTP_USER}>`,
        to: request.senderEmail,
        replyTo: request.recipientEmail,
        subject: "Response to Your Support Request",
        text: `Your Question:\n${request.question}\n\nResponse:\n${response.trim()}`,
      });
      console.log("Response email sent successfully ✅");
    } catch (emailErr) {
      console.error("Email sending failed:", emailErr.message);
    }

    res.status(201).json({
      success: true,
      message: "Response sent successfully ✅",
      response: supportResponse,
    });
  } catch (err) {
    console.error("Support response error:", err);
    res.status(500).json({
      message: "Unable to send response",
    });
  }
});

// ==========================================
// GET USER RESPONSES (For User/Member)
// ==========================================
app.get("/api/support/responses/:supportUserId", async (req, res) => {
  try {
    const responses = await SupportResponse.find({
      supportUserId: req.params.supportUserId,
      isRead: false,
    })
      .populate("supportRequestId")
      .sort({ createdAt: -1 });

    res.json(responses);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ==========================================
// MARK RESPONSE AS READ
// ==========================================
app.put("/api/support/responses/:id/read", async (req, res) => {
  try {
    const response = await SupportResponse.findByIdAndUpdate(
      req.params.id,
      { isRead: true },
      { new: true }
    );

    res.json({
      success: true,
      message: "Marked as read ✅",
      response,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ==========================================
// GET UNREAD RESPONSE COUNT
// ==========================================
app.get("/api/support/responses/unread-count/:supportUserId", async (req, res) => {
  try {
    const count = await SupportResponse.countDocuments({
      supportUserId: req.params.supportUserId,
      isRead: false,
    });
    res.json({ count });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.use(passport.initialize());

const createSupportToken = (user) =>
  jwt.sign(
    {
      id: user._id,
      email: user.email,
      type: "support",
    },
    process.env.JWT_SECRET,
    { expiresIn: "2h" }
  );

const requireSupportAuth = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.replace("Bearer ", "");

    if (!token) {
      return res.status(401).json({ message: "Support login required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    if (decoded.type !== "support") {
      return res.status(403).json({ message: "Invalid support account" });
    }

    req.supportUser = await SupportUser.findById(decoded.id);

    if (!req.supportUser) {
      return res.status(401).json({ message: "Support account not found" });
    }

    next();
  } catch {
    res.status(401).json({ message: "Invalid or expired login" });
  }
};

app.post("/api/support/auth/register", async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password || password.length < 6) {
      return res.status(400).json({
        message: "Name, email, and a password of at least 6 characters are required",
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const exists = await SupportUser.findOne({ email: normalizedEmail });

    if (exists) {
      return res.status(409).json({
        message: "Support account already exists",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = await SupportUser.create({
      name: name.trim(),
      email: normalizedEmail,
      password: hashedPassword,
      provider: "local",
    });

    res.status(201).json({
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
      },
      token: createSupportToken(user),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post("/api/support/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await SupportUser.findOne({
      email: email.trim().toLowerCase(),
    });

    if (!user || !user.password) {
      return res.status(401).json({
        message: "Invalid support email or password",
      });
    }

    const valid = await bcrypt.compare(password, user.password);

    if (!valid) {
      return res.status(401).json({
        message: "Invalid support email or password",
      });
    }

    res.json({
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
      },
      token: createSupportToken(user),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

passport.use(
  new GoogleStrategy(
    {
      clientID: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      callbackURL: process.env.GOOGLE_CALLBACK_URL,
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        const email = profile.emails?.[0]?.value?.toLowerCase();

        const user = await SupportUser.findOneAndUpdate(
          { email },
          {
            name: profile.displayName,
            email,
            googleId: profile.id,
            provider: "google",
          },
          { new: true, upsert: true }
        );

        done(null, user);
      } catch (err) {
        done(err);
      }
    }
  )
);

app.get(
  "/api/support/auth/google",
  passport.authenticate("google", {
    scope: ["profile", "email"],
    session: false,
  })
);

// Find this section and update it:

app.get(
  "/api/support/auth/google/callback",
  passport.authenticate("google", {
    session: false,
    failureRedirect: `${process.env.CLIENT_URL}/help?error=google`,
  }),
  (req, res) => {
    const token = jwt.sign(
      {
        id: req.user._id,
        email: req.user.email,
        type: "support",
      },
      process.env.JWT_SECRET,
      { expiresIn: "2h" }
    );

    res.redirect(
      `${process.env.CLIENT_URL}/help?supportToken=${encodeURIComponent(token)}`
    );
  }
);


const mailTransporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT),
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASSWORD,
  },
});

app.post(
  "/api/support/requests",
  requireSupportAuth,
  async (req, res) => {
    try {
     const { recipientEmail, question } = req.body;

if (!recipientEmail?.trim() || !question?.trim()) {
  return res.status(400).json({
    message: "Recipient email and question are required",
  });
}

     const supportRequest = await SupportRequest.create({
  supportUserId: req.supportUser._id,
  senderEmail: req.supportUser.email,
  recipientEmail: recipientEmail.trim(),
  question: question.trim(),
});

     const senderEmail = req.supportUser.email;

// Try to send email, but don't fail if it doesn't work
try {
  await mailTransporter.sendMail({
    from: `"Microfinance Support" <${process.env.SMTP_USER}>`,
    to: recipientEmail.trim(),
    replyTo: senderEmail,
    subject: "Technical Support Request",
    text:
      `Sender: ${senderEmail}\n\n` +
      question.trim(),
  });
  console.log("Email sent successfully ✅");
} catch (emailErr) {
  console.error("Email sending failed (request still saved):", emailErr.message);
}

      res.status(201).json({
        success: true,
        message: "Support request sent successfully ✅",
        request: supportRequest,
      });
    } catch (err) {
      console.error("Support Error:", err);
      res.status(500).json({
        message: "Unable to send support request",
      });
    }
  }
);

// =======================
// AUTH ROUTES (ይህንን ጨምር)
// =======================
// =======================
// AUTH ROUTES (የተስተካከለ ስሪት - Case Insensitive)
// =======================
// =======================
// AUTH LOGIN
// =======================
app.post("/api/auth/login", async (req, res) => {
  try {
    const { memberId, password, role } = req.body;
    const requestedRole = String(role || "").trim().toLowerCase();

    if (!SYSTEM_ROLES.includes(requestedRole)) {
      return res.status(400).json({ message: "Invalid system role" });
    }

    const user = await Employee.findOne({ memberId });

    if (!user) {
      return res.status(401).json({ message: "Member not found ❌" });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({ message: "Incorrect password ❌" });
    }

    if (String(user.role || "member").toLowerCase() !== requestedRole) {
      return res.status(401).json({ message: "Wrong role ❌" });
    }

    // 🔥 RETURN userRole in response
    res.json({
      success: true,
      user: memberResponse(user),
      token: createMemberToken(user)
    });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.get("/api/settings", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const role = String(decoded.role || "").trim().toLowerCase();
    if (decoded.type !== "member" || !SYSTEM_ROLES.includes(role)) {
      return res.status(403).json({ message: "Account access required" });
    }

    const [preferences, systemSettings] = await Promise.all([
      UserPreference.findOne({ employeeId: decoded.id }).lean(),
      SystemSetting.findOne({ key: "microfinance" }).lean(),
    ]);

    return res.json({
      preferences: preferences || null,
      system: {
        monthlyLatePenalty: systemSettings?.monthlyLatePenalty ?? 50,
      },
    });
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }
    console.error("Settings fetch failed:", err);
    return res.status(500).json({ message: "Could not load settings" });
  }
});

app.put("/api/settings/preferences", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const role = String(decoded.role || "").trim().toLowerCase();
    if (decoded.type !== "member" || !SYSTEM_ROLES.includes(role)) {
      return res.status(403).json({ message: "Account access required" });
    }

    const updates = {};
    const booleanPreferences = [
      "darkMode",
      "emailNotification",
      "loanNotification",
      "passwordNotification",
      "withdrawalNotification",
    ];
    for (const key of booleanPreferences) {
      if (Object.prototype.hasOwnProperty.call(req.body, key)) {
        if (typeof req.body[key] !== "boolean") {
          return res.status(400).json({ message: `${key} must be a boolean` });
        }
        updates[key] = req.body[key];
      }
    }

    if (Object.prototype.hasOwnProperty.call(req.body, "language")) {
      const supportedLanguages = ["English", "Amharic", "Oromiffa", "Tigrigna"];
      if (!supportedLanguages.includes(req.body.language)) {
        return res.status(400).json({ message: "Unsupported language" });
      }
      updates.language = req.body.language;
    }

    if (!Object.keys(updates).length) {
      return res.status(400).json({ message: "No supported preferences were provided" });
    }

    const preferences = await UserPreference.findOneAndUpdate(
      { employeeId: decoded.id },
      { $set: updates },
      { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true },
    ).lean();
    return res.json({ preferences });
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }
    console.error("Settings update failed:", err);
    return res.status(500).json({ message: "Could not update preferences" });
  }
});

app.put("/api/settings/system", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const role = String(decoded.role || "").trim().toLowerCase();
    if (decoded.type !== "member" || role !== "admin") {
      return res.status(403).json({ message: "Administrator access required" });
    }

    const monthlyLatePenalty = Number(req.body?.monthlyLatePenalty);
    if (
      req.body?.monthlyLatePenalty === undefined ||
      !Number.isFinite(monthlyLatePenalty) ||
      monthlyLatePenalty < 0
    ) {
      return res.status(400).json({ message: "Monthly late penalty must be a non-negative number" });
    }

    const systemSettings = await SystemSetting.findOneAndUpdate(
      { key: "microfinance" },
      { $set: { monthlyLatePenalty } },
      { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true },
    ).lean();
    return res.json({ system: { monthlyLatePenalty: systemSettings.monthlyLatePenalty } });
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }
    console.error("System settings update failed:", err);
    return res.status(500).json({ message: "Could not update system settings" });
  }
});

app.get("/api/mobile/dashboard", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const role = String(decoded.role || "").trim().toLowerCase();
    if (decoded.type !== "member" || !SYSTEM_ROLES.includes(role)) {
      return res.status(403).json({ message: "Account access required" });
    }

    const employee = await Employee.findById(decoded.id)
      .select("memberId firstName lastName phone gender birthDate maritalStatus totalSaving normalSaving voluntarySaving role createdAt");
    if (!employee) {
      return res.status(404).json({ message: "Member not found" });
    }

    const isMember = role === "member";
    const employeeQuery = isMember
      ? { _id: employee._id }
      : {};
    const depositQuery = isMember
      ? { $or: [{ employeeId: employee._id }, { memberId: employee.memberId }] }
      : {};
    const loanQuery = isMember
      ? { employeeId: employee._id }
      : ["loan manager", "vice loan manager"].includes(role)
        ? loanManagerVisibleQuery()
        : {};
    const paymentQuery = isMember ? { employeeId: employee._id } : {};
    const withdrawalQuery = isMember ? { employeeId: employee._id } : {};
    const [employees, deposits, loans, payments, withdrawals, passwordRequests] = await Promise.all([
      Employee.find(employeeQuery)
        .select("memberId firstName lastName phone gender birthDate maritalStatus category age role totalSaving normalSaving voluntarySaving fatherName motherName wifeName wifeFatherName wifeMotherName husbandName husbandFatherName husbandMotherName brothers sisters children createdAt")
        .sort({ firstName: 1, lastName: 1 }),
      Deposit.find(depositQuery)
        .select("employeeId memberId month year normalSaving voluntarySaving sharedPurchase registrationFee latePenalty depositForPurchase createdAt")
        .populate("employeeId", "memberId firstName lastName")
        .sort({ createdAt: -1 }),
      Loan.find(loanQuery)
        .select("principalAmount totalAmount remainingAmount loanType status loanOfficerStatus loanManagerStatus approvalStage isRead guarantors monthlyInstallment durationMonths loanStartDate paymentStartDate loanEndDate createdAt")
        .populate("employeeId", "memberId firstName lastName")
        .sort({ createdAt: -1 }),
      LoanPayment.find(paymentQuery)
        .select("employeeId loanId monthYear amountPaid interestPaid penalty totalPaid createdAt")
        .populate("employeeId", "memberId firstName lastName")
        .sort({ createdAt: -1 }),
      Withdrawal.find(withdrawalQuery)
        .select("employeeId fullName totalSaving reason status isRead createdAt")
        .populate("employeeId", "memberId firstName lastName")
        .sort({ createdAt: -1 }),
      isMember
        ? Promise.resolve([])
        : PasswordResetRequest.find()
            .select("memberId fullName status isRead requestedAt")
            .sort({ requestedAt: -1 }),
    ]);

    let guarantorCandidates = [];
    if (isMember) {
      const candidates = await Employee.find({
        role: "member",
        _id: { $ne: employee._id }
      }).select("_id memberId firstName lastName role");
      const candidateIds = candidates.map((candidate) => candidate._id);
      if (candidateIds.length > 0) {
        const [candidateDeposits, activeLoans, activeGuarantees] = await Promise.all([
          Deposit.find({ employeeId: { $in: candidateIds } })
            .select("employeeId normalSaving voluntarySaving"),
          Loan.find({
            employeeId: { $in: candidateIds },
            status: "approved",
            remainingAmount: { $gt: 0 }
          }).select("employeeId"),
          Loan.find({
            guarantors: { $in: candidateIds },
            status: "approved",
            remainingAmount: { $gt: 0 }
          }).select("guarantors")
        ]);
        const savingsByMember = new Map();
        const activeGuaranteesByMember = new Map();
        for (const deposit of candidateDeposits) {
          const id = String(deposit.employeeId);
          savingsByMember.set(
            id,
            (savingsByMember.get(id) || 0) +
              (Number(deposit.normalSaving) || 0) +
              (Number(deposit.voluntarySaving) || 0)
          );
        }
        for (const loan of activeGuarantees) {
          for (const guarantorId of new Set(loan.guarantors.map(String))) {
            activeGuaranteesByMember.set(guarantorId, (activeGuaranteesByMember.get(guarantorId) || 0) + 1);
          }
        }
        const membersWithActiveLoans = new Set(activeLoans.map((loan) => String(loan.employeeId)));
        guarantorCandidates = candidates.map((candidate) => ({
          ...candidate.toObject(),
          totalSaving: savingsByMember.get(String(candidate._id)) || 0,
          hasActiveLoan: membersWithActiveLoans.has(String(candidate._id)),
          activeGuarantees: activeGuaranteesByMember.get(String(candidate._id)) || 0
        }));
      }
    }

    return res.json({
      profile: {
        memberId: employee.memberId,
        firstName: employee.firstName,
        lastName: employee.lastName,
        phone: employee.phone,
        gender: employee.gender,
        birthDate: employee.birthDate,
        maritalStatus: employee.maritalStatus,
        totalSaving: employee.totalSaving,
        normalSaving: employee.normalSaving,
        voluntarySaving: employee.voluntarySaving,
        role: employee.role,
        createdAt: employee.createdAt,
      },
      members: employees,
      guarantorCandidates,
      savings: deposits,
      loans,
      payments,
      withdrawals,
      passwordRequests,
    });
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }

    console.error("Member dashboard fetch failed:", err);
    return res.status(500).json({ message: "Could not load member dashboard" });
  }
});


// =======================
// EMPLOYEE ROUTES
// =======================
function calculateAge(birthDate) {
  if (!birthDate) return 0;

  const today = new Date();
  const birth = new Date(birthDate);

  let age = today.getFullYear() - birth.getFullYear();

  const m = today.getMonth() - birth.getMonth();

  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) {
    age--;
  }

  return age;
}

app.get("/api/employees", async (req, res) => {
  try {

    const employees = await Employee.find();

    for (const emp of employees) {

      const age = calculateAge(emp.birthDate);
      const category = age >= 18 ? "Adult" : "Child";

      if (emp.age !== age || emp.category !== category) {
        emp.age = age;
        emp.category = category;
        await emp.save();
      }
    }

    const updatedEmployees = await Employee.find();

    res.json(updatedEmployees);

  } catch (err) {
    res.status(500).json({
      message: err.message
    });
  }
});

const bcrypt = require("bcryptjs");

app.post("/api/employees", async (req, res) => {
  try {
    const { password, birthDate, memberId } = req.body;
    const role = String(req.body.role || "member").trim().toLowerCase();

    if (!SYSTEM_ROLES.includes(role)) {
      return res.status(400).json({ message: "Invalid system role" });
    }

    // 1. Check duplicate memberId
    const exists = await Employee.findOne({ memberId });
    if (exists) {
      return res.status(400).json({ message: "duplicate memberId" });
    }

    // 2. Validate password
    if (!password) {
      return res.status(400).json({ message: "Password required" });
    }

    // 3. Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // 4. Calculate age (BACKEND ONLY)
    let age = 0;
    let category = "Child";

    if (birthDate) {
      const today = new Date();
      const birth = new Date(birthDate);

      age = today.getFullYear() - birth.getFullYear();

      const m = today.getMonth() - birth.getMonth();
      if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) {
        age--;
      }

      category = age >= 18 ? "Adult" : "Child";
    }

    // 5. Create employee
 const newEmp = new Employee({
  ...req.body,

  password: hashedPassword,
  age,
  category,
  role,
});

    await newEmp.save();

    res.status(201).json(newEmp);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
//new update
app.put("/api/employees/:id", async (req, res) => {
  try {
    if (req.body.role !== undefined) {
      const role = String(req.body.role).trim().toLowerCase();
      if (!SYSTEM_ROLES.includes(role)) {
        return res.status(400).json({ message: "Invalid system role" });
      }
      req.body.role = role;
    }

    if (req.body.birthDate) {
      const today = new Date();
      const birth = new Date(req.body.birthDate);

      let age = today.getFullYear() - birth.getFullYear();

      const m = today.getMonth() - birth.getMonth();
      if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) {
        age--;
      }

      req.body.age = age;
      req.body.category = age >= 18 ? "Adult" : "Child";
    }

    const updated = await Employee.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ message: "Employee not found" });
    }

    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.put("/api/employees/:id/terminate", async (req, res) => {
  try {
    // Get values sent from frontend
    const { totalSaving, reason } = req.body;

    // Find employee
    const employee = await Employee.findById(req.params.id);

    if (!employee) {
      return res.status(404).json({
        message: "Employee not found"
      });
    }

    // Save full employee information in Terminated collection
    const terminated = new Terminated({
      memberId: employee.memberId,

      category: employee.category,

      firstName: employee.firstName,
      lastName: employee.lastName,
      fullName: `${employee.firstName || ""} ${employee.lastName || ""}`.trim(),

      gender: employee.gender,
      birthDate: employee.birthDate,
      age: employee.age,

      phone: employee.phone,
      maritalStatus: employee.maritalStatus,
      role: employee.role,
      password: employee.password,

      fatherName: employee.fatherName,
      motherName: employee.motherName,

      wifeName: employee.wifeName,
      wifeFatherName: employee.wifeFatherName,
      wifeMotherName: employee.wifeMotherName,

      husbandName: employee.husbandName,
      husbandFatherName: employee.husbandFatherName,
      husbandMotherName: employee.husbandMotherName,

      brothers: employee.brothers || [],
      sisters: employee.sisters || [],
      children: employee.children || [],

      // termination information
      totalSaving: Number(totalSaving) || 0,
      reason: reason || "",

      terminatedAt: new Date()
    });

    await terminated.save();

    // Remove employee from Employee collection
    await Employee.findByIdAndDelete(employee._id);

    res.json({
      success: true,
      message: "Employee terminated successfully"
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      message: err.message
    });
  }
});

app.delete("/api/employees/:id", async (req, res) => {

  const id = req.params.id;

  await Employee.findByIdAndDelete(id);

  await Deposit.deleteMany({ employeeId: id });

  await RegistrationFee.deleteMany({
    employeeId: id
  });

  await LatePenalty.deleteMany({
    employeeId: id
  });

  await Loan.deleteMany({ employeeId: id });

  await Withdrawal.deleteMany({
    employeeId: id
  });

  res.json({
    message: "Employee fully deleted ✅"
  });
});

// =======================
// DEPOSIT ROUTES
// =======================

// CREATE DEPOSIT
// CREATE DEPOSIT (Alternative - if frontend sends memberId)
// UPDATE EMPLOYEE TOTAL SAVING after deposit
app.post("/api/deposits", async (req, res) => {

  try {

    let memberId = req.body.memberId;
    const employeeId = req.body.employeeId;
    if (!employeeId || !req.body.month || !req.body.year) {
      return res.status(400).json({ message: "Member, month, and year are required" });
    }

    // If memberId not provided, fetch from employee
    if (!memberId) {
      const employee = await Employee.findById(employeeId);
      if (!employee) {
        return res.status(400).json({
          message: "Employee not found"
        });
      }
      memberId = employee.memberId;
    }

    const employee = await Employee.findById(employeeId);
    if (!employee) {
      return res.status(400).json({ message: "Employee not found" });
    }

    const memberDeposits = await Deposit.find({
      $or: [
        { employeeId },
        { memberId: memberId || employee.memberId }
      ],
      month: req.body.month,
      year: String(req.body.year)
    }).limit(1);
    if (memberDeposits.length > 0) {
      return res.status(409).json({
        message: "A deposit already exists for this member and month"
      });
    }

    const isChild = String(employee.category || "").toLowerCase() === "child";
    const sharedPurchase = isChild ? 0 : (Number(req.body.sharedPurchase) || 0);
    const depositForPurchase = sharedPurchase * 500;

    const d = new Deposit({

      employeeId,
      memberId: memberId || employee.memberId,

      month: req.body.month,
      year: req.body.year,

      normalSaving: Number(req.body.normalSaving) || 0,
      voluntarySaving: Number(req.body.voluntarySaving) || 0,
      sharedPurchase,
      registrationFee: Number(req.body.registrationFee) || 0,
      latePenalty: Number(req.body.latePenalty) || 0,
      depositForPurchase

    });

    await d.save();

    // 🔥 UPDATE employee totalSaving with normal + voluntary only
    const allDeposits = await Deposit.find({ employeeId: req.body.employeeId });
    const newTotal = allDeposits.reduce((sum, dep) => {
      return sum + (parseFloat(dep.normalSaving) || 0) + (parseFloat(dep.voluntarySaving) || 0);
    }, 0);

    await Employee.findByIdAndUpdate(
      req.body.employeeId,
      { 
        totalSaving: newTotal,
        normalSaving: allDeposits.reduce((s, d) => s + (parseFloat(d.normalSaving) || 0), 0),
        voluntarySaving: allDeposits.reduce((s, d) => s + (parseFloat(d.voluntarySaving) || 0), 0)
      }
    );

    // =======================
    // SAVE REGISTRATION FEE
    // =======================
    if (Number(req.body.registrationFee) > 0) {
      const registration = new RegistrationFee({
        employeeId: req.body.employeeId,
        amount: Number(req.body.registrationFee),
        month: req.body.month,
        year: req.body.year
      });
      await registration.save();
    }

    // =======================
    // SAVE LATE PENALTY
    // =======================
    if (Number(req.body.latePenalty) > 0) {
      const penalty = new LatePenalty({
        employeeId: req.body.employeeId,
        amount: Number(req.body.latePenalty),
        month: req.body.month,
        year: req.body.year
      });
      await penalty.save();
    }

    res.json({
      message: "Deposit saved successfully ✅",
      deposit: d
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      message: "Error saving deposit ❌",
      error: err.message
    });
  }
});

// GET /api/dividends - Get all dividends for a specific year
// GET /api/dividends - Updated to show remaining after distribution
// Replace the /api/dividends route

// GET DIVIDENDS
app.get("/api/dividends", async (req, res) => {
  try {
    const year = Number(req.query.year);

    const [deposits, employees, report, distributions] =
      await Promise.all([
        Deposit.find(),
        Employee.find(),
        FinancialReport.findOne({ year }),
        ProfitDistribution.find({ year }).sort({
          updatedAt: -1,
          createdAt: -1,
        }),
      ]);

    const yearDeposits = deposits.filter(
      (d) => String(d.year) === String(year)
    );

    const totalShares = yearDeposits.reduce(
      (sum, d) => sum + Number(d.sharedPurchase || 0),
      0
    );

    const netProfit = Number(report?.netProfit || 0);

    const result = employees.map((employee) => {
      const memberDeposits = yearDeposits.filter((deposit) => {
        const depositEmployeeId = String(
          deposit.employeeId?._id ||
            deposit.employeeId ||
            ""
        );

        const depositMemberId = String(
          deposit.memberId ||
            deposit.employeeId?.memberId ||
            ""
        );

        return (
          depositEmployeeId === String(employee._id) ||
          depositMemberId === String(employee.memberId)
        );
      });

      const shares = memberDeposits.reduce(
        (sum, d) => sum + Number(d.sharedPurchase || 0),
        0
      );

      // This is the dividend shown before distribution.
      const calculatedDividend =
        totalShares > 0
          ? (shares / totalShares) * netProfit
          : 0;

      const distribution = distributions.find(
        (item) =>
          String(item.memberId) === String(employee.memberId) ||
          String(item.employeeId) === String(employee._id)
      );

      // Logic 1:
      // Once distributed, keep the original dividend unchanged.
      const dividendAmount = distribution
        ? Number(distribution.dividendAmount || 0)
        : calculatedDividend;

      // Logic 2:
      // After distribution, show the database remaining amount.
      const remainingAmount = distribution
        ? Number(distribution.remainingAmount || 0)
        : dividendAmount;

return {
  employeeId: employee._id,
  memberId: employee.memberId,
  firstName: employee.firstName,
  lastName: employee.lastName,
  year, // Required by Profit.js

  shares,
  totalShares,
  netProfit,
  dividendAmount: Number(dividendAmount.toFixed(2)),
  remainingAmount: Number(remainingAmount.toFixed(2)),
  distributedAmount: Number(
    distribution?.distributedAmount || 0
  ),
  isDistributed: Boolean(distribution)
};
    });

    res.json(result);
  } catch (err) {
    console.error("Dividend error:", err);
    res.status(500).json({
      message: "Failed to load dividends",
      error: err.message,
    });
  }
});
// =======================
// REQUEST PASSWORD RESET
// =======================
app.post("/api/password-reset-request", async (req, res) => {
  try {
    const { memberId } = req.body;

    const employee = await Employee.findOne({ memberId });

    if (!employee) {
      return res.status(404).json({
        message: "Member not found"
      });
    }

    // =========================
    // 🔥 ADMIN FLOW → DIRECT RESET
    // =========================
    if (employee.role?.toLowerCase() === "admin") {

      return res.json({
        success: true,
        isAdmin: true,
        message: "Admin detected. Redirecting to reset page",
        redirect: `/reset-password?memberId=${employee.memberId}`
      });
    }

    // =========================
    // 👤 MEMBER FLOW → NOTIFY ADMIN
    // =========================
    const existing = await PasswordResetRequest.findOne({
      memberId,
      status: "pending"
    });

    if (existing) {
      return res.status(400).json({
        message: "Password reset request already submitted"
      });
    }

    const request = new PasswordResetRequest({
      employeeId: employee._id,
      memberId: employee.memberId,
      fullName: employee.firstName + " " + employee.lastName,
      status: "pending",
      isRead: false
    });

    await request.save();

    res.json({
      success: true,
      isAdmin: false,
      message: "Request sent to admin successfully"
    });

  } catch (err) {
    res.status(500).json({
      message: err.message
    });
  }
});

app.post("/api/auth/admin-reset-password", async (req, res) => {
  try {
    const { memberId, newPassword, requesterRole } = req.body;

    const employee = await Employee.findOne({ memberId });

    if (!employee) {
      return res.status(404).json({
        message: "User not found"
      });
    }

    // =========================
    // 🚨 SECURITY CHECK HERE
    // =========================
    if (employee.role === "admin" && requesterRole !== "admin") {
      return res.status(403).json({
        message: "Not allowed to reset admin password"
      });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    employee.password = hashedPassword;
    await employee.save();

    res.json({
      success: true,
      message: "Password updated successfully"
    });

  } catch (err) {
    res.status(500).json({
      message: err.message
    });
  }
});

app.get("/api/password-reset-request/unread-count", async (req, res) => {
  const count = await PasswordResetRequest.countDocuments({
    isRead: false
  });

  res.json({ count });
});
// =======================
// GET RESET REQUESTS
// =======================
app.get("/api/password-reset-request", async (req, res) => {
  try {

    const requests =
      await PasswordResetRequest.find()
      .sort({ createdAt: -1 });

    res.json(requests);

  } catch (err) {

    res.status(500).json({
      message: err.message
    });
  }
});

app.put("/api/password-reset-request/:id/read", async (req, res) => {
  const updated = await PasswordResetRequest.findByIdAndUpdate(
    req.params.id,
    { isRead: true },
    { new: true }
  );

  res.json(updated);
});

//const bcrypt = require("bcryptjs");

// RESET PASSWORD
app.post("/api/auth/reset-password", async (req, res) => {
  try {
    const { memberId, newPassword } = req.body;

    console.log("RESET REQUEST:", req.body);

    const employee = await Employee.findOne({ memberId });

    console.log("FOUND EMPLOYEE:", employee);

    if (!employee) {
      return res.status(404).json({
        message: "Employee not found"
      });
    }

    // 🔐 HASH PASSWORD HERE
  const salt = await bcrypt.genSalt(10);
const hashedPassword = await bcrypt.hash(newPassword, salt);

employee.password = hashedPassword;
await employee.save();

    res.json({
      success: true,
      message: "Password reset successfully"
    });

  } catch (err) {
    res.status(500).json({
      message: err.message
    });
  }
});

//const bcrypt = require("bcryptjs");

// =======================
// APPROVE PASSWORD RESET
// =======================
app.put("/api/password-reset-request/:id/approve",
  async (req, res) => {
    try {
      const { id } = req.params;
      const { newPassword } = req.body;

      const request =
        await PasswordResetRequest.findById(id);

      if (!request) {
        return res.status(404).json({
          message: "Request not found",
        });
      }

      const employee =
        await Employee.findOne({
          memberId: request.memberId,
        });

      if (!employee) {
        return res.status(404).json({
          message: "Employee not found",
        });
      }

      // HASH PASSWORD
      const salt = await bcrypt.genSalt(10);
      const hashedPassword =
        await bcrypt.hash(newPassword, salt);

      // SAVE HASHED PASSWORD
      employee.password = hashedPassword;
      await employee.save();

      request.status = "approved";
      request.isRead = true;
      await request.save();

      res.json({
        message:
          "Password reset approved successfully",
      });
    } catch (error) {
      console.error(error);
      res.status(500).json({
        message: "Server error",
      });
    }
  }
);

// =======================
// REJECT PASSWORD RESET
// =======================
app.put("/api/password-reset-request/:id/reject",
  async (req, res) => {

    try {

      const request =
        await PasswordResetRequest.findById(
          req.params.id
        );

      if (!request) {
        return res.status(404).json({
          message: "Request not found"
        });
      }

      request.status = "rejected";

      await request.save();

      res.json({
        success: true,
        message:
          "Password reset request rejected"
      });

    } catch (err) {

      res.status(500).json({
        message: err.message
      });
    }
  }
);

app.put("/api/password-reset-request/:id/read",
  async (req, res) => {

    const request =
      await PasswordResetRequest.findByIdAndUpdate(
        req.params.id,
        { isRead: true },
        { new: true }
      );

    res.json(request);
  }
);
// GET DEPOSITS
app.get("/api/deposits", async (req, res) => {

  const data = await Deposit.find()
    .populate("employeeId");

  res.json(data);
});

// DELETE ALL DEPOSITS
app.delete("/api/deposits", async (req, res) => {

  await Deposit.deleteMany({});

  await RegistrationFee.deleteMany({});

  await LatePenalty.deleteMany({});

  res.json({
    message: "All deposits deleted ✅"
  });
});

// DELETE EMPLOYEE DEPOSITS
app.delete("/api/deposits/employee/:id", async (req, res) => {

  const employeeId = req.params.id;

  await Deposit.deleteMany({
    employeeId
  });

  await RegistrationFee.deleteMany({
    employeeId
  });

  await LatePenalty.deleteMany({
    employeeId
  });

  res.json({
    message:
      "Employee deposits reset successfully ✅"
  });
});

// =======================
// REGISTRATION FEES ROUTES
// =======================
app.get("/api/registration-fees", async (req, res) => {

  const data = await RegistrationFee.find()
    .populate("employeeId");

  res.json(data);
});

// =======================
// LATE PENALTIES ROUTES
// =======================
app.get("/api/late-penalties", async (req, res) => {

  const data = await LatePenalty.find()
    .populate("employeeId");

  res.json(data);
});

// =======================
// WITHDRAWAL ROUTES
// =======================
app.post("/api/withdrawals", async (req, res) => {
  const w = new Withdrawal(req.body);
  await w.save();
  res.json(w);
});

app.get("/api/withdrawals", async (req, res) => {
  const data = await Withdrawal.find().populate("employeeId");
  res.json(data);
});


app.put("/api/withdrawals/:id/read", async (req, res) => {
  const w = await Withdrawal.findByIdAndUpdate(
    req.params.id,
    { isRead: true },
    { new: true }
  );
  res.json(w);
});

app.get("/api/withdrawals/unread-count", async (req, res) => {
  try {
    const count = await Withdrawal.countDocuments({ isRead: false });
    res.json({ count });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.get("/api/withdrawals/filter", async (req, res) => {
  try {
    const { type } = req.query;

    let query = {};

    if (type === "unread") query.isRead = false;
    if (type === "seen") query.isRead = true;
    if (type === "pending") query.status = "pending";
    if (type === "approved") query.status = "approved";
    if (type === "rejected") query.status = "rejected";

    const data = await Withdrawal.find(query)
      .populate("employeeId")
      .sort({ createdAt: -1 });

    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
app.put("/api/withdrawals/:id/approve", async (req, res) => {

  const w = await Withdrawal.findByIdAndUpdate(

    req.params.id,

    {
      status: "approved",
      isRead: true
    },

    { new: true }

  );

  res.json(w);
});

app.put("/api/withdrawals/:id/approve", async (req, res) => {
  try {
    const withdrawal = await Withdrawal.findById(req.params.id);

    if (!withdrawal) {
      return res.status(404).json({ message: "Not found" });
    }

    withdrawal.status = "approved";
    withdrawal.isRead = true;

    await withdrawal.save();

    res.json(withdrawal);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});


app.put("/api/withdrawals/:id/reject", async (req, res) => {

  const w = await Withdrawal.findByIdAndUpdate(

    req.params.id,

    {
      status: "rejected",
      isRead: true
    },

    { new: true }

  );

  res.json(w);
});

// =======================
// CREATE LOAN
/// =======================
// LOAN SCHEMA (UPDATED)
// =======================


// =======================
// CREATE LOAN ROUTE (UPDATED)
// =======================
// =======================
// CREATE LOAN (WITH VALIDATION)
// =======================
// ==========================================
// CREATE LOAN (FINAL FULL VERSION)
// ==========================================
// ==========================================
// CREATE LOAN (FINAL FULL VERSION WITH NO-DEPOSIT CHECK)
// ==========================================
// ============================================================
// CREATE LOAN - COMPLETE UPDATED VERSION
// ============================================================
// ==========================================
// CREATE LOAN (BACKEND WITH DETAILED NAMES)
// ==========================================
app.post("/api/loans", requireSystemAccount(), async (req, res) => {
  try {
    const { 
      employeeId, 
      guarantors, 
      principalAmount, 
      loanType, 
      durationMonths, 
      externalGuarantors
    } = req.body;

    // 1. መሠረታዊ ፊልዶች መኖራቸውን ማረጋገጥ
    if (!employeeId || !principalAmount || !loanType || !durationMonths) {
      return res.status(400).json({ message: "እባክዎ ሁሉንም አስፈላጊ መረጃዎች ይሙሉ ❌" });
    }
    if (
      req.systemAccount.role === "member" &&
      String(employeeId) !== String(req.systemAccount.id)
    ) {
      return res.status(403).json({ message: "Members can only apply for their own loans" });
    }

    const amount = Number(principalAmount);
    const duration = Number(durationMonths);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ message: "Loan amount must be greater than zero" });
    }
    if (!Number.isInteger(duration) || duration < 1 || duration > 12) {
      return res.status(400).json({ message: "Loan duration must be between 1 and 12 months" });
    }
    if (!["normal", "holiday"].includes(loanType)) {
      return res.status(400).json({ message: "Invalid loan type ❌" });
    }

    if (!mongoose.Types.ObjectId.isValid(employeeId)) {
      return res.status(400).json({ message: "Invalid loan applicant" });
    }
    const borrower = await Employee.findById(employeeId).select("_id");
    if (!borrower) {
      return res.status(404).json({ message: "Loan applicant not found" });
    }
    const borrowerDeposits = await Deposit.find({ employeeId }).select("normalSaving voluntarySaving");
    const borrowerSaving = borrowerDeposits.reduce(
      (sum, deposit) => sum + (Number(deposit.normalSaving) || 0) + (Number(deposit.voluntarySaving) || 0),
      0
    );
    const maximumLoan = Math.min(borrowerSaving * 3, 300000);
    if (amount > maximumLoan) {
      return res.status(400).json({
        message: `Loan amount exceeds the member's borrowing limit of ${maximumLoan} ETB`
      });
    }

    let normalizedExternalGuarantors = [];
    if (externalGuarantors !== undefined) {
      if (!Array.isArray(externalGuarantors)) {
        return res.status(400).json({
          message: "External guarantors must be provided as a list"
        });
      }

      normalizedExternalGuarantors = externalGuarantors.map((guarantor) => {
        if (!guarantor || typeof guarantor !== "object" || Array.isArray(guarantor)) {
          return null;
        }

        return {
          fullName: String(guarantor.fullName || "").trim(),
          phone: String(guarantor.phone || "").trim(),
          digitalId: String(guarantor.digitalId || "").trim()
        };
      });

      if (
        normalizedExternalGuarantors.some(
          (guarantor) =>
            !guarantor ||
            !guarantor.fullName ||
            !guarantor.phone ||
            !/^\+2519\d{8}$/.test(guarantor.phone) ||
            !/^\d{16}$/.test(guarantor.digitalId)
        )
      ) {
        return res.status(400).json({
          message: "Each external guarantor must include a full name, a +2519XXXXXXXX phone number, and a 16-digit digital ID"
        });
      }
    }

    // A member must finish an open loan of this type before applying again.
    const unfinishedSameTypeLoan = await Loan.findOne({
      employeeId: employeeId,
      loanType: loanType,
      status: { $nin: ["rejected", "completed"] },
      remainingAmount: { $gt: 0 }
    });
    if (unfinishedSameTypeLoan) {
      return res.status(400).json({
        message: "You already have an unfinished loan of this type. Pay it off before applying for another one."
      });
    }

    // 3. የዋስትና ህጎች (ስማቸውን ለይቶ ለማውጣት)
    const gap = amount - borrowerSaving;
    const guarantorRequired = gap > 0;
    const memberGuarantors = Array.isArray(guarantors)
      ? [...new Set(guarantors.map(String))]
      : [];
    if (memberGuarantors.some((gId) => !mongoose.Types.ObjectId.isValid(gId))) {
      return res.status(400).json({ message: "One or more selected guarantors are invalid" });
    }

    if (guarantorRequired) {
      if (
        normalizedExternalGuarantors.length === 0 &&
        memberGuarantors.length === 0
      ) {
        return res.status(400).json({
          message: `ብድሩ ከቁጠባዎ በ ${gap} ብር ስለሚበልጥ ዋስ ማስገባት ግዴታ ነው! ❌`
        });
      }

      if (normalizedExternalGuarantors.length === 0) {
        let overLimitNames = []; // ለ 2 ሰው ዋስ የሆኑ
        let hasLoanNames = [];   // እራሳቸው ብድር ያለባቸው
        let totalGuarantorsSavingSum = 0;

        for (const gId of memberGuarantors) {
          // የዋሱን ስም ለማግኘት
          const guarantorInfo = await Employee.findById(gId);
          if (!guarantorInfo || guarantorInfo.role !== "member" || gId === String(employeeId)) {
            return res.status(400).json({ message: "Only another active member can be selected as a guarantor" });
          }
          const fullName = guarantorInfo
            ? `${guarantorInfo.firstName} ${guarantorInfo.lastName}`
            : "ያልታወቀ ዋስ";

          // i. ዋሱ እራሱ ብድር ካለበት
          const guarantorHasLoan = await Loan.findOne({
            employeeId: gId,
            status: "approved",
            remainingAmount: { $gt: 0 }
          });
          if (guarantorHasLoan) {
            hasLoanNames.push(fullName);
          }

          // ii. ዋሱ አስቀድሞ ለ 2 ብድሮች ዋስ መሆኑን መፈተሽ
          const activeGuaranteesCount = await Loan.countDocuments({
            guarantors: gId,
            status: "approved",
            remainingAmount: { $gt: 0 }
          });
          if (activeGuaranteesCount >= 2) {
            overLimitNames.push(fullName);
          }

          // iii. ቁጠባቸውን መደመር
          const guarantorDeposits = await Deposit.find({ employeeId: gId });
          const individualSum = guarantorDeposits.reduce((sum, d) =>
            sum + (d.normalSaving || 0) + (d.voluntarySaving || 0), 0
          );
          totalGuarantorsSavingSum += individualSum;
        }

        // --- ስህተቶቹን አቀናጅቶ መላክ ---
        if (overLimitNames.length > 0 || hasLoanNames.length > 0) {
          let errorParts = [];

          if (overLimitNames.length > 0) {
            errorParts.push(`${overLimitNames.join(", ")} አስቀድሞ ለ 2 ብድሮች ዋስ ስለሆኑ/ስለሆኑ ተጨማሪ ዋስትና መስጠት አይችልም/አይችሉም! ❌`);
          }
          if (hasLoanNames.length > 0) {
            errorParts.push(`${hasLoanNames.join(", ")} ያልተከፈለ ብድር ስላለበት/ስላለባቸው ዋስ መሆን አይችልም/አይችሉም! ❌`);
          }

          return res.status(400).json({ message: errorParts.join("\n") });
        }

        // iv. የቁጠባ ድምር ማረጋገጫ
        const requiredGuarantorSavings = gap;
        if (totalGuarantorsSavingSum < requiredGuarantorSavings) {
          return res.status(400).json({
            message: `የዋሶቹ ጠቅላላ ቁጠባ (${totalGuarantorsSavingSum} ብር) ከሚያስፈልገው ${requiredGuarantorSavings} ብር ያነሰ ነው! ❌`
          });
        }
      }
    }

    // 4. ብድሩን መመዝገብ
// 4. ብድሩን መመዝገብ

let interestRate;
let totalAmount;

// =========================
// NORMAL LOAN (15% COMPOUND)
// =========================
if (loanType === "normal") {
  interestRate = 0.15;

  const monthlyRate = interestRate / 12;

  totalAmount =
    amount *
    Math.pow(
      1 + monthlyRate,
      duration
    );
}

// =========================
// HOLIDAY LOAN (8% FLAT)
// =========================
else if (loanType === "holiday") {
  interestRate = 0.08;

  totalAmount =
    amount * (1 + interestRate);
}

// =========================
// INVALID TYPE
// =========================
else {
  return res.status(400).json({
    message: "Invalid loan type ❌"
  });
}

// round to nearest birr
// Always round UP
totalAmount = Math.ceil(totalAmount);

// Monthly installment
const monthlyInstallment =
  Math.ceil(
    totalAmount / duration
  );

// dates
const loanDate = new Date();
const paymentStartDate = addMonthsClamped(loanDate, 1);
const loanEndDate = addMonthsClamped(
  loanDate,
  duration
);

// create loan
const loan = new Loan({
  employeeId,

  guarantors:
    guarantorRequired && normalizedExternalGuarantors.length === 0 ? memberGuarantors : [],

  externalGuarantors: normalizedExternalGuarantors,

  principalAmount: amount,

  interestRate,

  totalAmount,

  loanType,

  durationMonths: String(duration),

  monthlyInstallment,

  loanStartDate: loanDate,

  paymentStartDate,

  loanEndDate,

  status: "pending",
  loanOfficerStatus: "pending",
  loanManagerStatus: "pending",
  approvalStage: "awaiting_loan_officer",

  remainingAmount: totalAmount
});

// debug log
console.log({
  principalAmount: amount,
  durationMonths,
  interestRate,
  totalAmount,
  monthlyInstallment
});

await loan.save();

return res.status(201).json({
  message: "Loan created successfully ✅",
  loan: sanitizeLoanResponse(loan)
});

  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "ስህተት ተፈጥሯል፡ " + err.message });
  }
});


// GET LOANS (Populate ለማድረግ)
// በ server.js ወይም በ loans route ውስጥ እንዲህ መሆን አለበት
app.get("/api/loans/notifications", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const loanNotificationRoles = [
      "admin",
      "loan officer",
      "loan manager",
      "vice loan manager",
      "accountant",
      "treasurer",
    ];
    if (
      decoded.type !== "member" ||
      !loanNotificationRoles.includes(String(decoded.role || "").toLowerCase())
    ) {
      return res.status(403).json({ message: "Loan staff access required" });
    }

    const role = String(decoded.role || "").trim().toLowerCase();
    const notificationQuery = {
      status: { $nin: ["approved", "rejected"] },
    };

    if (["loan manager", "vice loan manager"].includes(role)) {
      notificationQuery.$or = [
        {
          loanOfficerStatus: "approved",
          loanManagerStatus: { $in: ["pending", null] },
        },
        {
          approvalStage: "awaiting_loan_manager",
          loanManagerStatus: { $in: ["pending", null] },
        },
      ];
    } else {
      notificationQuery.$or = [
        { loanOfficerStatus: { $in: ["pending", null] } },
        { approvalStage: "awaiting_loan_officer" },
      ];
    }

    const loans = await Loan.find(notificationQuery)
      .select("+externalGuarantors.digitalId")
      .populate("employeeId")
      .populate("guarantors")
      .sort({ createdAt: -1 });

    return res.json(loans.map(sanitizeLoanNotificationResponse));
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }

    console.error("Loan notification fetch failed:", err);
    return res.status(500).json({ message: "Error fetching loan notifications" });
  }
});

app.put("/api/loans/:id/read", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const loanNotificationRoles = [
      "admin",
      "loan officer",
      "loan manager",
      "vice loan manager",
      "accountant",
      "treasurer",
    ];
    const role = String(decoded.role || "").toLowerCase();
    if (decoded.type !== "member" || !loanNotificationRoles.includes(role)) {
      return res.status(403).json({ message: "Loan staff access required" });
    }

    const loan = await Loan.findByIdAndUpdate(
      req.params.id,
      { isRead: true },
      { new: true, projection: { _id: 1, isRead: 1 } }
    );
    if (!loan) {
      return res.status(404).json({ message: "Loan not found" });
    }

    return res.json({ _id: loan._id, isRead: loan.isRead });
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }

    console.error("Loan notification read update failed:", err);
    return res.status(500).json({ message: "Could not mark loan notification as read" });
  }
});

app.get("/api/loans", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const role = String(decoded.role || "").trim().toLowerCase();
    if (decoded.type !== "member" || !SYSTEM_ROLES.includes(role)) {
      return res.status(403).json({ message: "Account access required" });
    }

    const loanQuery = role === "member"
      ? { employeeId: decoded.id }
      : ["loan manager", "vice loan manager"].includes(role)
        ? loanManagerVisibleQuery()
        : {};
    const loans = await Loan.find(loanQuery)
      .populate("employeeId") // ተበዳሪውን ለማምጣት
      .populate("guarantors") // ዋሶችን ለማምጣት (ይህ ወሳኝ ነው!)
      .sort({ createdAt: -1 });
    res.json(loans.map(sanitizeLoanResponse));
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }

    console.error("Loan fetch failed:", err);
    res.status(500).json({ message: "Error fetching loans" });
  }
});

/*app.put("/api/loans/:id/read", async (req, res) => {
  try {
    const loan = await Loan.findByIdAndUpdate(
      req.params.id,
      { isRead: true },
      { new: true }
    );

    if (!loan) {
      return res.status(404).json({
        message: "Loan not found"
      });
    }

    res.json(loan);

  } catch (err) {
    res.status(500).json({
      message: err.message
    });
  }
});*/

//reports
// =======================
// REPORT ROUTES
// =======================

// =========================================
// INDIVIDUAL MONTHLY REPORT
// =========================================
app.get("/api/reports/individual-monthly", async (req, res) => {
  try {
    const { employeeId, month, year } = req.query;

    const employee = await Employee.findById(employeeId);

    if (!employee) {
      return res.status(404).json({
        message: "Employee not found",
      });
    }

    // ==========================================
    // DEPOSITS
    // ==========================================

// Monthly deposits
// ==========================================
// DEPOSITS
// ==========================================

const mongoose = require("mongoose");

const monthNames = {
  "01": "January",
  "02": "February",
  "03": "March",
  "04": "April",
  "05": "May",
  "06": "June",
  "07": "July",
  "08": "August",
  "09": "September",
  "10": "October",
  "11": "November",
  "12": "December",
};

// Convert month number (05) to month name (May)
const selectedMonth = monthNames[month] || month;

// Convert employeeId to ObjectId
const employeeObjectId = new mongoose.Types.ObjectId(employeeId);

// Get all deposits for this employee
const allDeposits = await Deposit.find({
  employeeId: employeeObjectId,
});

// Get deposits only for the selected month/year
const monthlyDeposits = allDeposits.filter(
  d =>
    d.month === selectedMonth &&
    String(d.year) === String(year)
);

console.log("Employee :", employeeId);
console.log("Month    :", selectedMonth);
console.log("Year     :", year);
console.log("Found    :", monthlyDeposits.length);

// Monthly Normal Saving
const totalNormalSaving = monthlyDeposits.reduce(
  (sum, d) => sum + Number(d.normalSaving || 0),
  0
);

// Monthly Voluntary Saving
const totalVoluntarySaving = monthlyDeposits.reduce(
  (sum, d) => sum + Number(d.voluntarySaving || 0),
  0
);

// Monthly Deposit
const monthlyDeposit =
  totalNormalSaving + totalVoluntarySaving;

// Total Registration Fee
const registrationFee = allDeposits.reduce(
  (sum, d) => sum + Number(d.registrationFee || 0),
  0
);

// Monthly Deposit Penalty
const depositPenalty = monthlyDeposits.reduce(
  (sum, d) => sum + Number(d.latePenalty || 0),
  0
);

// Total Shared Purchase
const sharesPurchased = allDeposits.reduce(
  (sum, d) => sum + Number(d.sharedPurchase || 0),
  0
);

    // ==========================================
    // GET LATEST LOAN
    // ==========================================
const loan = await Loan.findOne({
  employeeId: employeeObjectId,
  status: "approved",
}).sort({
  createdAt: -1,
});

    let activeLoanAmount = 0;
    let remainingLoanAmount = 0;
    let loanStartDate = "N/A";
    let loanEndDate = "N/A";
    let loanInterestAmount = 0;

    if (loan && loan.status !== "completed") {
      activeLoanAmount = Number(loan.principalAmount) || 0;

      remainingLoanAmount =
        Number(loan.remainingAmount) || 0;

      loanStartDate = loan.createdAt;

      if (loan.dueDate) {
        loanEndDate = loan.dueDate;
      } else if (loan.durationMonths) {
        const end = new Date(loan.createdAt);
        end.setMonth(
          end.getMonth() + Number(loan.durationMonths)
        );
        loanEndDate = end;
      }

      // Loan Interest = Total Amount - Principal Amount
      loanInterestAmount =
        (Number(loan.totalAmount) || 0) -
        (Number(loan.principalAmount) || 0);
    }

    // ==========================================
    // MONTHLY LOAN PAYMENTS

// ==========================================
// LOAN PAYMENTS (ALL PAYMENTS FOR THIS LOAN)
// ==========================================

let payments = [];

if (loan) {
  payments = await LoanPayment.find({
    employeeId,
    loanId: loan._id,
  });
}

// Total Principal Paid
const loanPaidAmount = payments.reduce(
  (sum, p) => sum + (Number(p.amountPaid) || 0),
  0
);

// Total Penalty Paid
const loanPenalty = payments.reduce(
  (sum, p) => sum + (Number(p.penalty) || 0),
  0
);

// Total Interest Paid (All Months)
const interestPaid = payments.reduce(
  (sum, p) => sum + (Number(p.interestPaid) || 0),
  0
);

// Remaining Interest
const remainingInterest = Math.max(
  0,
  loanInterestAmount - interestPaid
);

    // ==========================================
    // RESPONSE
    // ==========================================
res.json({
  employee: {
    id: employee._id,
    memberId: employee.memberId,
    fullName:
      employee.firstName + " " + employee.lastName,
  },

  month,
  year,

  monthlyDeposit,

  normalSaving: totalNormalSaving,

  voluntarySaving: totalVoluntarySaving,

  registrationFee,

  depositPenalty,

  sharesPurchased,

  activeLoanAmount,

  loanStartDate,

  loanEndDate,

  loanInterestAmount,

  loanPaidAmount,

  remainingLoanAmount,

  interestPaid,

  remainingInterest,

  loanPenalty,
});
  } catch (err) {
    console.error(err);

    res.status(500).json({
      message: "Monthly report generation failed",
    });
  }
});

// =========================================
// INDIVIDUAL ANNUAL REPORT
// =========================================
app.get("/api/reports/individual-annual", async (req, res) => {

  try {

    const { employeeId, year } = req.query;

    const employee =
      await Employee.findById(employeeId);

    const deposits =
      await Deposit.find({
        employeeId,
        year
      });

// Annual Normal Saving
const annualNormalSaving = deposits.reduce(
  (sum, d) => sum + (d.normalSaving || 0),
  0
);

// Annual Voluntary Saving
const annualVoluntarySaving = deposits.reduce(
  (sum, d) => sum + (d.voluntarySaving || 0),
  0
);

// Total Annual Deposits
const totalAnnualDeposits =
  annualNormalSaving + annualVoluntarySaving;

    const sharesPurchased =
      deposits.reduce(
        (sum, d) =>
          sum + (d.sharedPurchase || 0),
        0
      );

    const registrationFees =
      await RegistrationFee.find({
        employeeId,
        year
      });

    const registrationFee =
      registrationFees.reduce(
        (sum, r) =>
          sum + (r.amount || 0),
        0
      );

    const penalties =
      await LatePenalty.find({
        employeeId,
        year
      });

    const totalAnnualDepositPenalties =
      penalties.reduce(
        (sum, p) =>
          sum + (p.amount || 0),
        0
      );

    const activeLoan =
      await Loan.findOne({
        employeeId,
        status: "approved",
        remainingAmount: { $gt: 0 }
      });

    const startDate =
      new Date(`${year}-01-01`);

    const endDate =
      new Date(`${year}-12-31`);

    const payments =
      await LoanPayment.find({

        employeeId,

        createdAt: {
          $gte: startDate,
          $lte: endDate
        }
      });

    const annualLoanPaid =
      payments.reduce(
        (sum, p) =>
          sum + (p.amountPaid || 0),
        0
      );

    const totalAnnualLoanPenalties =
      payments.reduce(
        (sum, p) =>
          sum + (p.penalty || 0),
        0
      );

    let loanInterestAmount = 0;

    if (activeLoan) {

      loanInterestAmount =
        activeLoan.principalAmount * 0.12;
    }

    const interestPaid =
      payments.reduce(
        (sum, p) =>
          sum +
          (
            (p.totalPaid || 0) -
            (p.amountPaid || 0)
          ),
        0
      );

    const remainingInterest = Math.max(
  0,
  loanInterestAmount - interestPaid
);
res.json({

  employee: {

    id: employee._id,

    memberId: employee.memberId,

    fullName:
      employee.firstName +
      " " +
      employee.lastName
  },

  year,

 

  totalAnnualDeposits,
   annualNormalSaving,

  annualVoluntarySaving,

  activeLoanAmount:
    activeLoan?.principalAmount || 0,

  loanInterestAmount,

  annualLoanPaid,

  remainingLoanAmount:
    activeLoan?.remainingAmount || 0,

  registrationFee,

  totalAnnualDepositPenalties,

  interestPaid,

  remainingInterest,

  totalAnnualLoanPenalties,

  sharesPurchased
});

  } catch (err) {

    console.error(err);

    res.status(500).json({
      message:
        "Annual report generation failed"
    });
  }
});


// POST /api/terminated/restore/:id
// POST /api/terminated/restore/:id
app.post("/api/terminated/restore/:id", async (req, res) => {
    try {
        const terminated = await Terminated.findById(req.params.id);

        if (!terminated) {
            return res.status(404).json({
                message: "Employee not found"
            });
        }

        // 🔥 FIND DEPOSITS BY memberId
        const deposits = await Deposit.find({ 
            employeeId: { $exists: true }
        }).populate("employeeId");

        // Filter deposits that belong to this member
        const memberDeposits = deposits.filter(d => 
            d.employeeId?.memberId === terminated.memberId || 
            d.memberId === terminated.memberId
        );

        console.log(`Found ${memberDeposits.length} deposits for member ${terminated.memberId}`);

        // 🔥 CALCULATE ONLY normal + voluntary savings
        const totalSaving = memberDeposits.reduce((sum, deposit) => {
            const normalSaving = parseFloat(deposit.normalSaving) || 0;
            const voluntarySaving = parseFloat(deposit.voluntarySaving) || 0;
            
            // Only sum normal and voluntary
            return sum + normalSaving + voluntarySaving;
        }, 0);

        // Calculate normal separately
        const normalSaving = memberDeposits.reduce((sum, d) => sum + (parseFloat(d.normalSaving) || 0), 0);
        const voluntarySaving = memberDeposits.reduce((sum, d) => sum + (parseFloat(d.voluntarySaving) || 0), 0);

        console.log(`Total Savings Calculated: ${totalSaving} ETB (Normal: ${normalSaving} + Voluntary: ${voluntarySaving})`);

        // Hash the password if it exists
        let hashedPassword = terminated.password;
        if (terminated.password && !terminated.password.startsWith("$2b$")) {
            const salt = await bcrypt.genSalt(10);
            hashedPassword = await bcrypt.hash(terminated.password, salt);
        } else {
            hashedPassword = terminated.password;
        }

        const restoredEmployee = new Employee({
            memberId: terminated.memberId,
            category: terminated.category,

            firstName: terminated.firstName,
            lastName: terminated.lastName,

            gender: terminated.gender,
            birthDate: terminated.birthDate,
            age: terminated.age,

            phone: terminated.phone,
            maritalStatus: terminated.maritalStatus || "",

            role: terminated.role,
            password: hashedPassword,

            fatherName: terminated.fatherName || "",
            motherName: terminated.motherName || "",

            wifeName: terminated.wifeName || "",
            wifeFatherName: terminated.wifeFatherName || "",
            wifeMotherName: terminated.wifeMotherName || "",

            husbandName: terminated.husbandName || "",
            husbandFatherName: terminated.husbandFatherName || "",
            husbandMotherName: terminated.husbandMotherName || "",

            brothers: terminated.brothers || [],
            sisters: terminated.sisters || [],
            children: terminated.children || [],

            // 🔥 ONLY normal + voluntary
            totalSaving: totalSaving,
            normalSaving: normalSaving,
            voluntarySaving: voluntarySaving
        });

        const savedEmployee = await restoredEmployee.save();

        // Update all deposits to reference the new employee ID
        const updateResult = await Deposit.updateMany(
            { 
                $or: [
                    { employeeId: { $exists: false } },
                    { "employeeId.memberId": terminated.memberId }
                ]
            },
            { employeeId: savedEmployee._id }
        );

        console.log(`Updated ${updateResult.modifiedCount} deposit records`);

        // Delete from terminated collection
        await Terminated.findByIdAndDelete(req.params.id);

        res.json({
            success: true,
            message: `Employee restored successfully! Total Savings: ${totalSaving} ETB ✅`,
            employee: {
                _id: savedEmployee._id,
                memberId: savedEmployee.memberId,
                firstName: savedEmployee.firstName,
                lastName: savedEmployee.lastName,
                totalSaving: savedEmployee.totalSaving,
                normalSaving: savedEmployee.normalSaving,
                voluntarySaving: savedEmployee.voluntarySaving,
                calculatedSavings: {
                    totalSaving: totalSaving,
                    normalSaving: normalSaving,
                    voluntarySaving: voluntarySaving,
                    depositCount: memberDeposits.length,
                    depositsUpdated: updateResult.modifiedCount
                }
            }
        });

    } catch (err) {
        console.error("Restore Error:", err);
        res.status(500).json({
            message: "Restore failed: " + err.message,
            error: err
        });
    }
});

// =========================================
// TOTAL MEMBERS REPORT
// =========================================
app.get("/api/reports/total-members", async (req, res) => {
  try {
    const { month, year, type } = req.query;

    // 1. የሰነዶች ፊልተር (Deposits Query)
    let depositQuery = { year };
    if (type === "monthly") {
      depositQuery.month = month;
    }
    const deposits = await Deposit.find(depositQuery);

    // 2. የብድር ክፍያ ፊልተር (Loan Payments Filtering Logic)
    // ይህ ክፍል ነው ያንን የተሳሳተ ትልቅ ቁጥር የሚያስተካክለው
    let paymentQuery = {};
    if (type === "monthly") {
      // ለወር ከሆነ፡ የወሩ መጀመሪያ እና መጨረሻ ቀን
      const startDate = new Date(`${year}-${month}-01T00:00:00Z`);
      const endDate = new Date(startDate);
      endDate.setMonth(endDate.getMonth() + 1);
      paymentQuery.createdAt = { $gte: startDate, $lt: endDate };
    } else {
      // ለአመት ከሆነ፡ የአመቱ መጀመሪያ እና መጨረሻ ቀን
      const startDate = new Date(`${year}-01-01T00:00:00Z`);
      const endDate = new Date(`${year}-12-31T23:59:59Z`);
      paymentQuery.createdAt = { $gte: startDate, $lte: endDate };
    }

    const payments = await LoanPayment.find(paymentQuery);
    const loans = await Loan.find({ status: "approved" });

    // 3. ስሌቶች (Calculations)
    const totalSavings = deposits.reduce(
      (sum, d) => sum + (d.normalSaving || 0) + (d.voluntarySaving || 0),
      0
    );

    const totalShares = deposits.reduce(
      (sum, d) => sum + (d.sharedPurchase || 0),
      0
    );

    const totalRegistrationFees = deposits.reduce(
      (sum, d) => sum + (d.registrationFee || 0),
      0
    );

    const totalDepositPenalties = deposits.reduce(
      (sum, d) => sum + (d.latePenalty || 0),
      0
    );

    const totalLoanAmount = loans.reduce(
      (sum, l) => sum + (l.principalAmount || 0),
      0
    );

    const totalRemainingLoan = loans.reduce(
      (sum, l) => sum + (l.remainingAmount || 0),
      0
    );

    // አሁን ፊልተር የተደረገውን ብቻ ይደምራል
    const totalLoanPaid = payments.reduce(
      (sum, p) => sum + (p.amountPaid || 0),
      0
    );

    const totalLoanPenalties = payments.reduce(
      (sum, p) => sum + (p.penalty || 0),
      0
    );

    // 4. ውጤቱን መላክ
    res.json({
      totalMembers: await Employee.countDocuments(),
      totalSavings,
      totalShares,
      totalRegistrationFees,
      totalDepositPenalties,
      totalLoanAmount,
      totalRemainingLoan,
      totalLoanPaid, // አሁን 0 ይሆናል (በዚያ ወር ዳታ ከሌለ)
      totalLoanPenalties
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      message: "Total members report failed",
      error: err.message
    });
  }
});

// =======================
// APPROVE LOAN
// =======================
app.put("/api/loans/:id/approve", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const role = String(decoded.role || "").trim().toLowerCase();

    const loan = await Loan.findById(req.params.id);
    if (!loan) {
      return res.status(404).json({ message: "Loan not found" });
    }

    if (role === "loan officer") {
      if (loan.loanOfficerStatus !== "pending") {
        return res.status(400).json({ message: "Loan officer approval already processed" });
      }

      loan.loanOfficerStatus = "approved";
      loan.approvalStage = "awaiting_loan_manager";
      loan.status = "pending";
      loan.isRead = false;
      await loan.save();
      return res.json(sanitizeLoanResponse(loan));
    }

    if (["loan manager", "vice loan manager"].includes(role)) {
      const officerApproved =
        loan.loanOfficerStatus === "approved" ||
        loan.approvalStage === "awaiting_loan_manager";
      if (!officerApproved) {
        return res.status(400).json({ message: "Loan must be approved by the loan officer first" });
      }

      if (loan.loanManagerStatus != null && loan.loanManagerStatus !== "pending") {
        return res.status(400).json({ message: "Manager approval already processed" });
      }

      loan.loanManagerStatus = "approved";
      loan.approvalStage = "approved";
      loan.status = "approved";
      loan.isRead = true;
      await loan.save();
      return res.json(sanitizeLoanResponse(loan));
    }

    return res.status(403).json({ message: "You are not allowed to approve this loan" });
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }

    console.error("Loan approve failed:", err);
    return res.status(500).json({ message: "Loan approval failed" });
  }
});

// =======================
// REJECT LOAN
// =======================
app.put("/api/loans/:id/reject", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const role = String(decoded.role || "").trim().toLowerCase();

    const loan = await Loan.findById(req.params.id);
    if (!loan) {
      return res.status(404).json({ message: "Loan not found" });
    }

    if (role === "loan officer") {
      if (loan.loanOfficerStatus !== "pending") {
        return res.status(400).json({ message: "Loan officer decision already recorded" });
      }

      loan.loanOfficerStatus = "rejected";
      loan.loanManagerStatus = "rejected";
      loan.approvalStage = "rejected";
      loan.status = "rejected";
      loan.isRead = true;
      await loan.save();
      return res.json(sanitizeLoanResponse(loan));
    }

    if (["loan manager", "vice loan manager"].includes(role)) {
      const officerApproved =
        loan.loanOfficerStatus === "approved" ||
        loan.approvalStage === "awaiting_loan_manager";
      if (!officerApproved) {
        return res.status(400).json({ message: "Loan must be approved by the loan officer first" });
      }

      if (loan.loanManagerStatus != null && loan.loanManagerStatus !== "pending") {
        return res.status(400).json({ message: "Manager decision already recorded" });
      }

      loan.loanManagerStatus = "rejected";
      loan.approvalStage = "rejected";
      loan.status = "rejected";
      loan.isRead = true;
      await loan.save();
      return res.json(sanitizeLoanResponse(loan));
    }

    return res.status(403).json({ message: "You are not allowed to reject this loan" });
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }

    console.error("Loan reject failed:", err);
    return res.status(500).json({ message: "Loan rejection failed" });
  }
});

// =======================
// LOAN PAYMENTS
// =======================
app.post("/api/loan-payments", requireSystemAccount(SYSTEM_STAFF_ROLES), async (req, res) => {
  try {
    const {
      loanId,
      employeeId,
      amountPaid,     // Principal
      interestPaid,   // Interest
      penalty,
      monthYear
    } = req.body;

    if (!mongoose.Types.ObjectId.isValid(loanId) || !mongoose.Types.ObjectId.isValid(employeeId)) {
      return res.status(400).json({ message: "Invalid loan or member" });
    }

    const loan = await Loan.findById(loanId);

    if (!loan) {
      return res.status(404).json({
        message: "Loan not found"
      });
    }
    if (String(loan.employeeId) !== String(employeeId)) {
      return res.status(400).json({ message: "Payment member does not match the selected loan" });
    }
    if (loan.status !== "approved") {
      return res.status(400).json({ message: "Only approved loans can receive payments" });
    }
    if (typeof monthYear !== "string" || !monthYear.trim()) {
      return res.status(400).json({ message: "Payment month is required" });
    }

    const existingPayment = await LoanPayment.findOne({ loanId, monthYear: monthYear.trim() });
    if (existingPayment) {
      return res.status(409).json({ message: `A payment is already recorded for ${monthYear.trim()}` });
    }

    const paymentStartDate =
      loan.paymentStartDate || addMonthsClamped(loan.createdAt, 1);
    const firstPaymentDay = new Date(paymentStartDate);
    firstPaymentDay.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (today < firstPaymentDay) {
      return res.status(400).json({
        message: `Loan payments start on ${paymentStartDate.toLocaleDateString()}`
      });
    }

    const principalPaid = Number(amountPaid ?? 0);
    const monthlyInterest = Number(interestPaid ?? 0);
    const monthlyPenalty = Number(penalty ?? 0);
    if (
      !Number.isFinite(principalPaid) ||
      !Number.isFinite(monthlyInterest) ||
      !Number.isFinite(monthlyPenalty) ||
      principalPaid < 0 ||
      monthlyInterest < 0 ||
      monthlyPenalty < 0 ||
      principalPaid + monthlyInterest + monthlyPenalty <= 0
    ) {
      return res.status(400).json({ message: "Payment amounts must be non-negative and the total must be greater than zero" });
    }

    const totalMonthlyPaid =
      principalPaid +
      monthlyInterest +
      monthlyPenalty;

    console.log("========== PAYMENT ==========");
    console.log("Loan ID:", loanId);
    console.log("Before:", loan.remainingAmount);
    console.log("Principal:", principalPaid);
    console.log("Interest:", monthlyInterest);
    console.log("Penalty:", monthlyPenalty);
    console.log("Total:", totalMonthlyPaid);

    // Prevent overpayment
    if (totalMonthlyPaid > loan.remainingAmount) {
      return res.status(400).json({
        message: `Cannot pay more than remaining balance (${loan.remainingAmount})`
      });
    }

    // Save payment record
    const payment = new LoanPayment({
      loanId,
      employeeId,
      monthYear: monthYear.trim(),
      amountPaid: principalPaid,
      interestPaid: monthlyInterest,
      penalty: monthlyPenalty,
      totalPaid: totalMonthlyPaid
    });

    await payment.save();

    // Update loan balance
    loan.remainingAmount =
      Number(loan.remainingAmount) -
      totalMonthlyPaid;

    if (loan.remainingAmount < 0) {
      loan.remainingAmount = 0;
    }

    if (loan.remainingAmount === 0) {
      loan.status = "completed";
    }

    await loan.save();

    // Verify saved value
    const updatedLoan = await Loan.findById(loanId);

    console.log("After:", updatedLoan.remainingAmount);
    console.log("============================");

    res.status(200).json({
      success: true,
      message: "Payment recorded successfully",
      remainingAmount: updatedLoan.remainingAmount,
      loanStatus: updatedLoan.status
    });

  } catch (err) {
    console.error("Loan Payment Error:", err);

    res.status(500).json({
      success: false,
      message: err.message
    });
  }
});

app.post("/api/loan-payments/batch", requireSystemAccount(SYSTEM_STAFF_ROLES), async (req, res) => {
  const { loanId, employeeId, payments } = req.body;
  if (
    !mongoose.Types.ObjectId.isValid(loanId) ||
    !mongoose.Types.ObjectId.isValid(employeeId) ||
    !Array.isArray(payments) ||
    payments.length < 2 ||
    payments.length > 12
  ) {
    return res.status(400).json({ message: "Provide a valid loan, member, and 2 to 12 monthly payments" });
  }

  let session;
  try {
    session = await mongoose.startSession();
    let response;
    await session.withTransaction(async () => {
      const loan = await Loan.findById(loanId).session(session);
      if (!loan) {
        throw Object.assign(new Error("Loan not found"), { statusCode: 404 });
      }
      if (String(loan.employeeId) !== String(employeeId)) {
        throw Object.assign(new Error("Payment member does not match the selected loan"), { statusCode: 400 });
      }
      if (loan.status !== "approved") {
        throw Object.assign(new Error("Only approved loans can receive payments"), { statusCode: 400 });
      }

      const paymentStartDate = loan.paymentStartDate || addMonthsClamped(loan.createdAt, 1);
      const firstPaymentDay = new Date(paymentStartDate);
      firstPaymentDay.setHours(0, 0, 0, 0);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (today < firstPaymentDay) {
        throw Object.assign(
          new Error(`Loan payments start on ${paymentStartDate.toLocaleDateString()}`),
          { statusCode: 400 },
        );
      }

      const months = new Set();
      const normalizedPayments = payments.map((payment) => {
        const monthYear = typeof payment?.monthYear === "string" ? payment.monthYear.trim() : "";
        const amountPaid = Number(payment?.amountPaid ?? 0);
        const interestPaid = Number(payment?.interestPaid ?? 0);
        const penalty = Number(payment?.penalty ?? 0);
        if (
          !monthYear ||
          months.has(monthYear) ||
          !Number.isFinite(amountPaid) ||
          !Number.isFinite(interestPaid) ||
          !Number.isFinite(penalty) ||
          amountPaid < 0 ||
          interestPaid < 0 ||
          penalty < 0 ||
          amountPaid + interestPaid + penalty <= 0
        ) {
          throw Object.assign(new Error("Each month must be unique and have valid, positive payment amounts"), {
            statusCode: 400,
          });
        }
        months.add(monthYear);
        return {
          loanId: loan._id,
          employeeId: loan.employeeId,
          monthYear,
          amountPaid,
          interestPaid,
          penalty,
          totalPaid: amountPaid + interestPaid + penalty,
        };
      });

      const existingPayment = await LoanPayment.findOne({
        loanId: loan._id,
        monthYear: { $in: [...months] },
      }).session(session);
      if (existingPayment) {
        throw Object.assign(
          new Error(`A payment is already recorded for ${existingPayment.monthYear}`),
          { statusCode: 409 },
        );
      }

      const totalPaid = normalizedPayments.reduce((sum, payment) => sum + payment.totalPaid, 0);
      if (totalPaid > Number(loan.remainingAmount)) {
        throw Object.assign(
          new Error(`Cannot pay more than the remaining balance (${loan.remainingAmount})`),
          { statusCode: 400 },
        );
      }

      await LoanPayment.insertMany(normalizedPayments, { session });
      loan.remainingAmount = Math.max(0, Number(loan.remainingAmount) - totalPaid);
      if (loan.remainingAmount === 0) {
        loan.status = "completed";
      }
      await loan.save({ session });
      response = {
        success: true,
        message: "Payments recorded successfully",
        remainingAmount: loan.remainingAmount,
        loanStatus: loan.status,
      };
    });

    return res.status(200).json(response);
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    console.error("Loan payment batch failed:", err);
    return res.status(500).json({ message: "Could not record monthly payments" });
  } finally {
    if (session) {
      await session.endSession();
    }
  }
});

//IncomeExpense logicapp.get("/loan-payments", async (req, res) => {


// ==========================================
// FINANCIAL REPORT SCHEMA
// ==========================================
const financialReportSchema = new mongoose.Schema({

  year: {
    type: Number,
    required: true,
    unique: true
  },

  registrationFees: {
    type: Number,
    default: 0
  },

  lateDepositPenalty: {
    type: Number,
    default: 0
  },

  loanInterestPaid: {
    type: Number,
    default: 0
  },

  lateLoanPenalty: {
    type: Number,
    default: 0
  },

  bankIncomes: [
    {
      name: String,
      amount: {
        type: Number,
        default: 0
      }
    }
  ],

  otherIncomes: [
    {
      name: String,
      amount: {
        type: Number,
        default: 0
      }
    }
  ],

  expenses: [
    {
      title: String,
      amount: {
        type: Number,
        default: 0
      }
    }
  ],

  totalIncome: {
    type: Number,
    default: 0
  },

  totalExpense: {
    type: Number,
    default: 0
  },

  netProfit: {
    type: Number,
    default: 0
  }

}, { timestamps: true });

const FinancialReport = mongoose.model(
  "FinancialReport",
  financialReportSchema
);

const balanceSheetSchema = new mongoose.Schema({
  year: { type: Number, required: true, unique: true },
  previousYear: { type: Number, required: true },
  formData: { type: mongoose.Schema.Types.Mixed, required: true },
  totals: { type: mongoose.Schema.Types.Mixed, required: true },
  savedAt: { type: Date, default: Date.now },
}, { timestamps: true });

const BalanceSheet = mongoose.model("BalanceSheet", balanceSheetSchema);

const balanceSheetFields = [
  "cashOnHand",
  "cashAtBank",
  "accountsReceivable",
  "otherReceivable",
  "officeEquipment",
  "furniture",
  "vehicle",
  "building",
  "accountsPayable",
  "taxPayable",
  "otherLiability",
  "capital",
  "reserve",
  "retainedEarnings",
];

const verifyBalanceSheetAccess = (req, res, allowMemberRead = true) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      res.status(401).json({ message: "Authentication required" });
      return null;
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const role = String(decoded.role || "").toLowerCase();
    if (decoded.type !== "member" || !SYSTEM_ROLES.includes(role)) {
      res.status(403).json({ message: "Account access required" });
      return null;
    }
    if (!allowMemberRead && role === "member") {
      res.status(403).json({ message: "Staff access required to save balance sheets" });
      return null;
    }
    return decoded;
  } catch (err) {
    const status = err.name === "JsonWebTokenError" || err.name === "TokenExpiredError"
      ? 401
      : 500;
    res.status(status).json({
      message: status === 401 ? "Invalid or expired login" : "Could not verify account access",
    });
    return null;
  }
};

app.get("/api/balance-sheets/:year", async (req, res) => {
  if (!verifyBalanceSheetAccess(req, res)) return;
  const year = Number(req.params.year);
  if (!Number.isInteger(year)) {
    return res.status(400).json({ message: "A valid year is required" });
  }
  try {
    const report = await BalanceSheet.findOne({ year });
    return res.json(report);
  } catch (err) {
    console.error("Balance sheet load failed:", err);
    return res.status(500).json({ message: "Could not load balance sheet" });
  }
});

app.put("/api/balance-sheets/:year", async (req, res) => {
  if (!verifyBalanceSheetAccess(req, res, false)) return;
  const year = Number(req.params.year);
  const previousYear = Number(req.body.previousYear);
  const source = req.body.formData;
  if (!Number.isInteger(year) || !Number.isInteger(previousYear) ||
      !source || typeof source !== "object" || Array.isArray(source)) {
    return res.status(400).json({ message: "Valid year, previous year, and balance sheet values are required" });
  }

  const formData = {};
  for (const field of balanceSheetFields) {
    const value = Number(source[field] || 0);
    if (!Number.isFinite(value)) {
      return res.status(400).json({ message: `Invalid amount for ${field}` });
    }
    formData[field] = value;
  }

  const currentAssets =
    formData.cashOnHand + formData.cashAtBank + formData.accountsReceivable +
    formData.otherReceivable;
  const fixedAssets =
    formData.officeEquipment + formData.furniture + formData.vehicle + formData.building;
  const liabilities =
    formData.accountsPayable + formData.taxPayable + formData.otherLiability;
  const equity = formData.capital + formData.reserve + formData.retainedEarnings;
  const totals = {
    currentAssets,
    fixedAssets,
    totalAssets: currentAssets + fixedAssets,
    liabilities,
    equity,
    totalLiabilitiesEquity: liabilities + equity,
  };

  if (Math.abs(totals.totalAssets - totals.totalLiabilitiesEquity) >= 0.01) {
    return res.status(400).json({ message: "Balance sheet is not balanced" });
  }

  try {
    const report = await BalanceSheet.findOneAndUpdate(
      { year },
      { $set: { year, previousYear, formData, totals, savedAt: new Date() } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return res.json({ message: "Balance sheet saved successfully", report });
  } catch (err) {
    console.error("Balance sheet save failed:", err);
    return res.status(500).json({ message: "Could not save balance sheet" });
  }
});

const profitDistributionSchema = new mongoose.Schema(
  {
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Employee",
      required: true,
    },
    memberId: {
      type: String,
      required: true,
    },
    year: {
      type: Number,
      required: true,
    },
    dividendAmount: {
      type: Number,
      default: 0,
    },
    savingAmount: {
      type: Number,
      default: 0,
    },
    shareAmount: {
      type: Number,
      default: 0,
    },
    distributedAmount: {
      type: Number,
      default: 0,
    },
    remainingAmount: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      default: "approved",
    },
    distributedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

const ProfitDistribution = mongoose.model(
  "ProfitDistribution",
  profitDistributionSchema
);

// ==========================================
// SAVE FINANCIAL REPORT
// ==========================================
app.post("/api/financial-reports", async (req, res) => {

  try {

    const {

      year,

      registrationFees,
      lateDepositPenalty,
      loanInterestPaid,
      lateLoanPenalty,

      bankIncomes,
      otherIncomes,
      expenses,

      totalIncome,
      totalExpense,
      netProfit

    } = req.body;

    // CHECK IF YEAR ALREADY EXISTS
    const existingReport =
      await FinancialReport.findOne({ year });

    // ==================================
    // UPDATE EXISTING YEAR REPORT
    // ==================================
    if (existingReport) {

      existingReport.registrationFees =
        registrationFees || 0;

      existingReport.lateDepositPenalty =
        lateDepositPenalty || 0;

      existingReport.loanInterestPaid =
        loanInterestPaid || 0;

      existingReport.lateLoanPenalty =
        lateLoanPenalty || 0;

      existingReport.bankIncomes =
        bankIncomes || [];

      existingReport.otherIncomes =
        otherIncomes || [];

      existingReport.expenses =
        expenses || [];

      existingReport.totalIncome =
        totalIncome || 0;

      existingReport.totalExpense =
        totalExpense || 0;

      existingReport.netProfit =
        netProfit || 0;

      await existingReport.save();

      return res.json({
        success: true,
        message: "Financial report updated successfully ✅",
        report: existingReport
      });
    }

    // ==================================
    // CREATE NEW REPORT
    // ==================================
    const report = new FinancialReport({

      year,

      registrationFees,
      lateDepositPenalty,
      loanInterestPaid,
      lateLoanPenalty,

      bankIncomes,
      otherIncomes,

      expenses,

      totalIncome,
      totalExpense,
      netProfit

    });

    await report.save();

    res.status(201).json({
      success: true,
      message: "Financial report saved successfully ✅",
      report
    });

  } catch (err) {

    console.error("FINANCIAL REPORT ERROR:", err);

    res.status(500).json({
      success: false,
      message: "Failed to save financial report ❌",
      error: err.message
    });
  }
});


// ==========================================
// GET ALL FINANCIAL REPORTS
// ==========================================
app.get("/api/financial-reports", async (req, res) => {
  try {
    const { year } = req.query;

    let query = {};

    if (year) {
      query.year = Number(year);
    }

    const reports = await FinancialReport.find(query);

    res.json(reports);

  } catch (err) {
    res.status(500).json({
      message: err.message
    });
  }
});

app.get("/api/reports/cash-flow", (req, res) => {
  return res.status(501).json({
    message: "Cash Flow is unavailable until a general ledger and account mappings are defined.",
  });
});

app.get("/api/reports/check-balance", (req, res) => {
  return res.status(501).json({
    message: "Check Balance is unavailable until a general ledger and debit/credit mappings are defined.",
  });
});


app.put("/api/loans/:id/status", async (req, res) => {
  try {
    const { status } = req.body;

    const loan = await Loan.findById(req.params.id);

    if (!loan) {
      return res.status(404).json({
        message: "Loan not found"
      });
    }

    loan.status = status;

    await loan.save();

    res.json({
      success: true,
      loan: sanitizeLoanResponse(loan)
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      message: err.message
    });
  }
});


app.delete("/api/loans/:id", async (req, res) => {
  try {
    const loan = await Loan.findById(req.params.id);

    if (!loan) {
      return res.status(404).json({
        message: "Loan not found"
      });
    }

    // Allow deleting completed loans
    if (loan.status !== "completed") {
      const paymentStarted =
        Number(loan.remainingAmount || 0) <
        Number(loan.totalAmount || 0);

      if (paymentStarted) {
        return res.status(400).json({
          message:
            "Cannot delete loan because payment has started"
        });
      }
    }

    // delete related payments too
    await LoanPayment.deleteMany({
      loanId: loan._id
    });

    await Loan.findByIdAndDelete(req.params.id);

    res.json({
      success: true,
      message: "Loan deleted successfully ✅"
    });

  } catch (err) {
    console.error(err);

    res.status(500).json({
      message: err.message
    });
  }
});


// =======================
// PROFIT DISTRIBUTION SCHEMA
// =======================


//total loan interest paid

// =======================
// GET ALL LOAN PAYMENTS FOR FINANCIAL REPORT
// =======================
app.get("/api/loan-payments/all", requireSystemAccount(SYSTEM_STAFF_ROLES), async (req, res) => {

  try {

    const payments = await LoanPayment.find();


    res.json(payments);


  } catch (err) {

    console.error(err);

    res.status(500).json({
      message: "Failed to load all loan payments"
    });

  }

});
// =======================
// TOTAL SHARES
// =======================
app.get("/api/deposits/total-shares", async (req, res) => {
  try {
    const deposits = await Deposit.find();

    const totalShares = deposits.reduce(
      (sum, d) => sum + Number(d.sharedPurchase || 0),
      0
    );

    res.json({
      totalShares
    });

  } catch (err) {
    res.status(500).json({
      message: err.message
    });
  }
});


// =======================
// GET PROFIT DISTRIBUTIONS
// =======================
app.get("/api/profit-distributions", async (req, res) => {
  try {

    const data = await ProfitDistribution.find()
      .populate("employeeId")
      .sort({ createdAt: -1 });

    res.json(data);

  } catch (err) {
    res.status(500).json({
      message: err.message
    });
  }
});
// =======================
// SAVE PROFIT DISTRIBUTION
// =======================
// POST /api/profit-distributions
// SAVE OR UPDATE PROFIT DISTRIBUTION
app.post("/api/profit-distributions", async (req, res) => {
  try {
    const {
      employeeId,
      memberId,
      year,
      dividendAmount,
      savingAmount,
      shareAmount,
    } = req.body;

    const employee = await Employee.findById(employeeId);

    if (!employee) {
      return res.status(404).json({
        message: "Employee not found",
      });
    }

    const finalMemberId = memberId || employee.memberId;
    const finalYear = Number(year);

    const currentSaving = Number(savingAmount || 0);
    const currentShare = Number(shareAmount || 0);
    const currentDistribution =
      currentSaving + currentShare;

    const existing = await ProfitDistribution.findOne({
      memberId: finalMemberId,
      year: finalYear,
    }).sort({
      updatedAt: -1,
      createdAt: -1,
    });

    // Keep the first/original dividend forever.
    const originalDividend = existing
      ? Number(existing.dividendAmount || 0)
      : Number(dividendAmount || 0);

    const previousRemaining = existing
      ? Number(existing.remainingAmount || 0)
      : originalDividend;

    const previousDistributed = existing
      ? Number(existing.distributedAmount || 0)
      : 0;

    if (currentDistribution <= 0) {
      return res.status(400).json({
        message: "Distribution amount must be greater than zero",
      });
    }

    if (currentDistribution > previousRemaining) {
      return res.status(400).json({
        message: `Distribution cannot exceed remaining dividend (${previousRemaining.toFixed(
          2
        )} ETB)`,
      });
    }

    const newRemaining =
      previousRemaining - currentDistribution;

    const newDistributed =
      previousDistributed + currentDistribution;

    const distribution =
      await ProfitDistribution.findOneAndUpdate(
        {
          memberId: finalMemberId,
          year: finalYear,
        },
        {
          employeeId: employee._id,
          memberId: finalMemberId,
          year: finalYear,

          // Logic 1: never replace the original dividend.
          dividendAmount: originalDividend,

          savingAmount:
            Number(existing?.savingAmount || 0) +
            currentSaving,

          shareAmount:
            Number(existing?.shareAmount || 0) +
            currentShare,

          distributedAmount: newDistributed,
          remainingAmount: Math.max(0, newRemaining),
          status: "approved",
          distributedAt: new Date(),
        },
        {
          new: true,
          upsert: true,
          setDefaultsOnInsert: true,
        }
      );

    res.json({
      success: true,
      message: "Profit distribution saved successfully ✅",
      distribution,
    });
  } catch (err) {
    console.error("Profit distribution error:", err);

    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

app.get("/api/financial-reports/net-profit/:year", async (req, res) => {
  try {
    const year = Number(req.params.year);

    const report = await FinancialReport.findOne({ year });

    if (!report) {
      return res.json({ netProfit: 0 });
    }

    res.json({
      netProfit: report.netProfit || 0,
    });

  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
});


app.get("/api/profit-distribution/year-summary/:year", async (req, res) => {
  try {
    const year = Number(req.params.year);

    const report = await FinancialReport.findOne({ year });

    res.json({
      year,
      netProfit: report?.netProfit || 0,
    });
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
});


// ==========================================
// GET REPORT BY YEAR
// ==========================================
app.get("/api/financial-reports/:year", async (req, res) => {

  try {

    const report =
      await FinancialReport.findOne({
        year: Number(req.params.year)
      });

    if (!report) {

      return res.status(404).json({
        message: "Financial report not found"
      });
    }

    res.json(report);

  } catch (err) {

    res.status(500).json({
      message: err.message
    });
  }
});


// ==========================================
// DELETE FINANCIAL REPORT
// ==========================================
app.delete("/api/financial-reports/:id", async (req, res) => {

  try {

    await FinancialReport.findByIdAndDelete(
      req.params.id
    );

    res.json({
      success: true,
      message: "Financial report deleted ✅"
    });

  } catch (err) {

    res.status(500).json({
      message: err.message
    });
  }
});


// ==========================================
// UPDATE FINANCIAL REPORT
// ==========================================
app.put("/api/financial-reports/:id", async (req, res) => {

  try {

    const updated =
      await FinancialReport.findByIdAndUpdate(

        req.params.id,

        req.body,

        { new: true }

      );

    res.json({
      success: true,
      message: "Financial report updated ✅",
      report: updated
    });

  } catch (err) {

    res.status(500).json({
      message: err.message
    });
  }
});


// GET LOAN PAYMENTS


app.get("/api/loan-payments/check", requireSystemAccount(SYSTEM_STAFF_ROLES), async (req, res) => {
  const { loanId, month } = req.query;
  if (!mongoose.Types.ObjectId.isValid(loanId) || typeof month !== "string" || !month.trim()) {
    return res.status(400).json({ message: "A valid loan and payment month are required" });
  }
  const existing = await LoanPayment.findOne({ loanId, monthYear: month.trim() });
  
  if (existing) {
    res.json({ 
      exists: true, 
      paymentId: existing._id, 
      currentAmount: existing.amountPaid || 0,
      currentInterest: existing.interestPaid || 0, // ስሙን አረጋግጥ
      currentPenalty: existing.penalty || 0 
    });
  } else {
    res.json({ exists: false });
  }
});

// =======================
// GET ALL LOAN PAYMENTS
// =======================
app.get("/api/loan-payments", requireSystemAccount(), async (req, res) => {

  try {

    const { loanId, employeeId } = req.query;
    if (!mongoose.Types.ObjectId.isValid(loanId) || !mongoose.Types.ObjectId.isValid(employeeId)) {
      return res.status(400).json({ message: "A valid loan and member are required" });
    }
    if (
      req.systemAccount.role === "member" &&
      String(employeeId) !== String(req.systemAccount.id)
    ) {
      return res.status(403).json({ message: "Members can only view their own payment history" });
    }
    const loan = await Loan.findById(loanId).select("_id employeeId");
    if (!loan || String(loan.employeeId) !== String(employeeId)) {
      return res.status(404).json({ message: "Loan payment history not found" });
    }


    const payments = await LoanPayment.find({
      loanId: loanId,
      employeeId: employeeId
    });


    res.json(payments);


  } catch (err) {

    console.error(err);

    res.status(500).json({
      message: "Failed to load payment history"
    });

  }

});


app.get("/api/employees/:memberId", async (req, res) => {
  try {
    const employee = await Employee.findOne({ memberId: req.params.memberId });
    console.log("Found Employee in DB:", employee); // 💡 ሰርቨሩ ላይ ዳታው መገኘቱን እይ

    if (!employee) {
      return res.status(404).json({ message: "Employee not found" });
    }
    res.json(employee);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.put("/api/auth/change-password", async (req, res) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.type !== "member" || !SYSTEM_ROLES.includes(String(decoded.role || "").toLowerCase())) {
      return res.status(403).json({ message: "Account access required" });
    }

    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== "string" || typeof newPassword !== "string" || newPassword.length < 6) {
      return res.status(400).json({ message: "Current password and a new password of at least 6 characters are required" });
    }

    const employee = await Employee.findById(decoded.id);
    if (!employee) {
      return res.status(404).json({ message: "Account not found" });
    }
    if (!await bcrypt.compare(currentPassword, employee.password)) {
      return res.status(400).json({ message: "Current password is incorrect" });
    }

    const salt = await bcrypt.genSalt(10);
    employee.password = await bcrypt.hash(newPassword, salt);
    await employee.save();
    return res.json({ message: "Password updated successfully" });
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Invalid or expired login" });
    }
    console.error("Password update failed:", err);
    return res.status(500).json({ message: "Could not update password" });
  }
});

app.put("/api/employees/profile/:memberId", async (req, res) => {
  try {

    const { phone, password } = req.body;

    const updatedEmployee =
      await Employee.findOneAndUpdate(

        { memberId: req.params.memberId },

        {
          $set: {
            phone,
            password
          }
        },

        { new: true }
      );

    if (!updatedEmployee) {

      return res.status(404).json({
        message: "Employee not found"
      });
    }

    res.json(updatedEmployee);

  } catch (err) {

    res.status(500).json({
      message: err.message
    });
  }
});


// UPDATE EXISTING MONTHLY PAYMENT
app.put("/api/loan-payments/:id", requireSystemAccount(SYSTEM_STAFF_ROLES), async (req, res) => {
  try {
    const { amountPaid, interestPaid, penalty } = req.body;

    // safe numbers
    const pPaid = Number(amountPaid ?? 0);
    const iPaid = Number(interestPaid ?? 0);
    const pen = Number(penalty ?? 0);
    if (
      !Number.isFinite(pPaid) ||
      !Number.isFinite(iPaid) ||
      !Number.isFinite(pen) ||
      pPaid < 0 ||
      iPaid < 0 ||
      pen < 0 ||
      pPaid + iPaid + pen <= 0
    ) {
      return res.status(400).json({ message: "Payment amounts must be non-negative and the total must be greater than zero" });
    }

    const existingPayment = await LoanPayment.findById(req.params.id);
    if (!existingPayment)
      return res.status(404).json({ message: "Not found" });

    const loan = await Loan.findById(existingPayment.loanId);
    if (!loan)
      return res.status(404).json({ message: "Loan not found" });

    // ====================================
    // STEP 1: OLD TOTAL PAYMENT
    // ====================================
    const oldTotal =
      Number(existingPayment.amountPaid || 0) +
      Number(existingPayment.interestPaid || 0) +
      Number(existingPayment.penalty || 0);

    // ====================================
    // STEP 2: NEW TOTAL PAYMENT
    // ====================================
    const newTotal = pPaid + iPaid + pen;

    // ====================================
    // STEP 3: RESTORE THEN APPLY
    // ====================================
    const restoredBalance = Number(loan.remainingAmount) + oldTotal;
    if (newTotal > restoredBalance) {
      return res.status(400).json({ message: "Updated payment cannot exceed the remaining loan balance" });
    }
    loan.remainingAmount = restoredBalance - newTotal;

    if (loan.remainingAmount <= 0) {
      loan.status = "completed";
    } else if (loan.status === "completed") {
      loan.status = "approved";
    }

    await loan.save();

    // ====================================
    // UPDATE PAYMENT RECORD
    // ====================================
    existingPayment.amountPaid = pPaid;
    existingPayment.interestPaid = iPaid;
    existingPayment.penalty = pen;
    existingPayment.totalPaid = newTotal;

    await existingPayment.save();

    res.json({
      message: "Updated successfully ✅",
      payment: existingPayment,
    });

  } catch (err) {
    console.error("DEBUG ERROR:", err);
    res.status(500).json({ message: err.message });
  }
});

// server.js

// Individual Report Logic
app.get("/api/reports/individual", async (req, res) => {
  const { employeeId, month, year, type } = req.query;

  try {
    const query = { employeeId, year: parseInt(year) };
    if (type === "monthly") query.month = month;

    // ዳታዎችን ከየክፍሉ ሰብስቦ ማምጣት
    const deposits = await Deposit.find(query);
    const loans = await Loan.find({ employeeId, status: "active" });
    const payments = await LoanPayment.find(query);

    // ስሌቶች (Calculations)
    const totalNormal = deposits.reduce((sum, d) => sum + (d.normalSaving || 0), 0);
    const totalVoluntary = deposits.reduce((sum, d) => sum + (d.voluntarySaving || 0), 0);
    
    // ሪፖርቱን ማደራጀት
    const reportData = {
      totalDeposit: totalNormal + totalVoluntary,
      activeLoan: loans[0] || null, // አሁን ያለ ብድር
      loanPaid: payments.reduce((sum, p) => sum + (p.principalAmount || 0), 0),
      interestPaid: payments.reduce((sum, p) => sum + (p.interestAmount || 0), 0),
      penalties: payments.reduce((sum, p) => sum + (p.penalty || 0), 0),
      registrationFee: 0, // አስፈላጊ ከሆነ ከሌላ ስብስብ (Collection) ይጨመራል
      shares: 0 // የሼር ብዛት
    };

    res.json(reportData);
  } catch (err) {
    res.status(500).json({ error: "Report generation failed" });
  }
});

// =======================
// DASHBOARD
// =======================
app.get("/api/dashboard", async (req, res) => {
  try {

    const employeesCount =
      await Employee.countDocuments();

    const deposits = await Deposit.find();

    const registrationFees =
      await RegistrationFee.find();

    const latePenalties =
      await LatePenalty.find();

   const activeLoans = await Loan.countDocuments({
      status: "approved", // <--- Approved የሆኑትን ብቻ ይቆጥራል
      remainingAmount: { $gt: 0 }
    });

    const totalSavings = deposits.reduce(
      (sum, d) => {

        return (
          sum +
          (d.normalSaving || 0) +
          (d.voluntarySaving || 0)
        );

      }, 0
    );

    const totalRegistrationFees =
      registrationFees.reduce((sum, r) => {

        return sum + (r.amount || 0);

      }, 0);

    const totalLatePenalties =
      latePenalties.reduce((sum, p) => {

        return sum + (p.amount || 0);

      }, 0);

    res.json({

      employees: employeesCount,

      totalSavings,

      activeLoans,

      totalRegistrationFees,

      totalLatePenalties

    });

  } catch (err) {

    console.error(err);

    res.status(500).json({
      message: "Dashboard error ❌"
    });
  }
});



// ==========================================
// FINANCIAL REPORTS LOGIC (API ENDPOINTS)
// ==========================================

// 3. Total Members Report (Monthly & Annual)
app.get("/api/reports/total-members", async (req, res) => {
  try {
    const { month, year, type } = req.query;
    
    let filter = { year };
    if (type === "monthly") {
      filter.month = month;
    }

    const allDeposits = await Deposit.find(filter);
    const allLoans = await Loan.find({ status: "approved" });

    res.json({
      period: type === "monthly" ? `${month}/${year}` : year,
      totalMembersSavings: allDeposits.reduce((sum, d) => sum + (d.normalSaving || 0) + (d.voluntarySaving || 0), 0),
      totalCapitalFromShares: allDeposits.reduce((sum, d) => sum + (d.sharedPurchase || 0), 0),
      totalRegistrationIncome: allDeposits.reduce((sum, d) => sum + (d.registrationFee || 0), 0),
      totalActiveLoanAssets: allLoans.reduce((sum, l) => sum + l.remainingAmount, 0),
      totalPenaltyIncome: allDeposits.reduce((sum, d) => sum + (d.latePenalty || 0), 0)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});



// =======================
// TERMINATED
// =======================
app.post("/api/terminated", async (req, res) => {

  const t = new Terminated(req.body);

  await t.save();

  res.json(t);
});

app.get("/api/terminated", async (req, res) => {

  const data = await Terminated.find()
    .sort({ terminatedAt: -1 });

  res.json(data);
});

app.delete("/api/terminated/:id", async (req, res) => {

  await Terminated.findByIdAndDelete(
    req.params.id
  );

  res.json({
    message: "Deleted permanently ✅"
  });
});

// =======================
// START SERVER
// =======================
const path = require("path");
//const { default: IncomeExpense } = require("../client/src/pages/IncomeExpense");

// ሰርቨሩ ካለበት ፎልደር አንድ እርምጃ ወደ ኋላ ወጥቶ ወደ client/build እንዲገባ ያደርጋል
const buildPath = path.join(__dirname, "..", "client", "build");

app.use("/api", (req, res) => {
  res.status(404).json({ message: "API route not found" });
});

app.use(express.static(buildPath));

app.get("*", (req, res) => {
  res.sendFile(path.join(buildPath, "index.html"), (err) => {
    if (err) {
      res.status(500).send("የሪአክት ቢልድ ፋይል አልተገኘም! እባክህ Render ላይ Build መደረጉን አረጋግጥ።");
    }
  });
});

// START SERVER
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server is running successfully on port ${PORT} 🚀`);
});

app.post("/api/auth/passkey/register/options", async (req, res) => {
  try {
    const { memberId, password, role } = req.body;
    const user = await Employee.findOne({ memberId: memberId?.trim() });

    if (!user || !user.password || !(await bcrypt.compare(password || "", user.password))) {
      return res.status(401).json({ message: "Password login is required before enabling fingerprint login" });
    }
    if (user.role?.toLowerCase() !== role?.toLowerCase()) {
      return res.status(401).json({ message: "Wrong role" });
    }

    const options = await generateRegistrationOptions({
      rpName: "Micro-Finance",
      rpID: webAuthnRpID,
      userName: user.memberId,
      userDisplayName: `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.memberId,
      userID: new TextEncoder().encode(String(user._id)),
      excludeCredentials: (user.passkeys || []).map((key) => ({
        id: key.credentialID,
        transports: key.transports,
      })),
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
    });

    user.passkeyRegistrationChallenge = options.challenge;
    await user.save();
    res.json(options);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post("/api/auth/passkey/register/verify", async (req, res) => {
  try {
    const { memberId, password, role, response } = req.body;
    const user = await Employee.findOne({ memberId: memberId?.trim() });
    if (!user || !(await bcrypt.compare(password || "", user.password))) {
      return res.status(401).json({ message: "Password login is required before enabling fingerprint login" });
    }
    if (user.role?.toLowerCase() !== role?.toLowerCase() || !user.passkeyRegistrationChallenge) {
      return res.status(400).json({ message: "Invalid passkey registration" });
    }

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: user.passkeyRegistrationChallenge,
      expectedOrigin: webAuthnOrigin,
      expectedRPID: webAuthnRpID,
    });
    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ message: "Fingerprint registration failed" });
    }

    const { credential } = verification.registrationInfo;
    user.passkeys = (user.passkeys || []).filter((key) => key.credentialID !== credential.id);
    user.passkeys.push({
      credentialID: credential.id,
      publicKey: Buffer.from(credential.publicKey),
      counter: credential.counter,
      transports: response.response.transports || [],
    });
    user.passkeyRegistrationChallenge = undefined;
    await user.save();
    res.json({ success: true, message: "Fingerprint login enabled" });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.post("/api/auth/passkey/login/options", async (req, res) => {
  try {
    const user = await Employee.findOne({ memberId: req.body.memberId?.trim() });
    if (!user || !user.passkeys?.length) {
      return res.status(404).json({ message: "Fingerprint login is not enabled for this member" });
    }
    const options = await generateAuthenticationOptions({
      rpID: webAuthnRpID,
      allowCredentials: user.passkeys.map((key) => ({
        id: key.credentialID,
        transports: key.transports,
      })),
      userVerification: "required",
    });
    user.passkeyAuthenticationChallenge = options.challenge;
    await user.save();
    res.json(options);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post("/api/auth/passkey/login/verify", async (req, res) => {
  try {
    const { memberId, role, response } = req.body;
    const user = await Employee.findOne({ memberId: memberId?.trim() });
    const passkey = user?.passkeys?.find((key) => key.credentialID === response?.id);
    if (!user || !passkey || user.role?.toLowerCase() !== role?.toLowerCase()) {
      return res.status(401).json({ message: "Invalid fingerprint login" });
    }

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: user.passkeyAuthenticationChallenge,
      expectedOrigin: webAuthnOrigin,
      expectedRPID: webAuthnRpID,
      credential: {
        id: passkey.credentialID,
        publicKey: passkey.publicKey,
        counter: passkey.counter,
        transports: passkey.transports,
      },
    });
    if (!verification.verified) return res.status(401).json({ message: "Fingerprint verification failed" });

    passkey.counter = verification.authenticationInfo.newCounter;
    user.passkeyAuthenticationChallenge = undefined;
    await user.save();
    res.json({ success: true, user: memberResponse(user), token: createMemberToken(user) });
  } catch (err) {
    res.status(401).json({ message: err.message });
  }
});