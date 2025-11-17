const express = require("express");
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

const LEAVE_DATA_JSON =
  process.env.LEAVE_DATA_JSON ||
  path.join(__dirname, "leave_days.json");

app.use(express.json());

// === Utility Functions ===

function loadLeaveData() {
  try {
    if (!fs.existsSync(LEAVE_DATA_JSON)) {
      fs.writeFileSync(
        LEAVE_DATA_JSON,
        JSON.stringify({ dates: [], holidays: [] }, null, 2)
      );
    }
    const raw = fs.readFileSync(LEAVE_DATA_JSON, "utf8");
    const parsed = JSON.parse(raw || "{}");
    const dates = Array.isArray(parsed.dates) ? parsed.dates : [];
    const holidays = Array.isArray(parsed.holidays) ? parsed.holidays : [];
    return { dates, holidays };
  } catch (err) {
    console.error("❌ Failed to read leave data file:", err);
    return { dates: [], holidays: [] };
  }
}

function saveLeaveData(newData) {
  const existing = loadLeaveData();

  // Merge and deduplicate entries
  const mergedDates = Array.from(
    new Set([
      ...(existing.dates || []).map((d) => String(d).trim()),
      ...((newData.dates || []).map((d) => String(d).trim())),
    ])
  );

  const mergedHolidays = Array.from(
    new Set([
      ...(existing.holidays || []).map((d) => String(d).trim()),
      ...((newData.holidays || []).map((d) => String(d).trim())),
    ])
  );

  const payload = { dates: mergedDates, holidays: mergedHolidays };
  fs.writeFileSync(LEAVE_DATA_JSON, JSON.stringify(payload, null, 2));
  return payload;
}

async function isOnLeaveToday() {
  const today = new Date().toISOString().split("T")[0];
  const { dates, holidays } = loadLeaveData();
  const merged = new Set([...dates, ...holidays].map((d) => String(d).trim()));

  if (merged.has(today)) {
    console.log(`🛑 Leave/holiday found for ${today}, skipping attendance.`);
    return true;
  }

  console.log(`✅ No leave/holiday for ${today}, proceeding with attendance.`);
  return false;
}

// === HRStop Functions ===
async function login(page, email, password) {
  console.log("🔵 Opening HRStop portal...");
  await page.goto("https://ccube.hrstop.com/");

  await page.waitForSelector("input[name='Email'], #Email", { timeout: 15000 });

  console.log("🔵 Logging in...");
  await page.fill("input[name='Email'], #Email", email);
  await page.fill("input[name='Password'], #Password", password);

  const postClickWaiters = [
    page
      .waitForNavigation({ waitUntil: "networkidle", timeout: 15000 })
      .catch(() => null),
    page
      .waitForSelector(
        ".validation-summary-errors li, .alert-danger, .error-message",
        { timeout: 12000 }
      )
      .catch(() => null),
  ];

  await Promise.all([
    page.click("button[type='submit'], input[type='submit'], .btn-primary"),
    Promise.race(postClickWaiters),
  ]);

  const currentUrl = page.url();
  const loginFormStillVisible = await page.$("#LoginForm");

  if (loginFormStillVisible || currentUrl.includes("login")) {
    throw new Error("Login failed: Check credentials");
  }

  console.log("🟢 Logged in!");
  if (!page.url().includes("Dashboard")) {
    await page.goto("https://ccube.hrstop.com/Dashboard/Index");
  }
}

async function clockIn(page) {
  console.log("🔎 Searching for Clock In button...");
  const selectors = [
    "button#timein",
    "button[onclick*='PunchTimeIn']",
    "button:has-text('Clock In')",
    "a:has-text('Clock In')",
  ];

  for (const selector of selectors) {
    if (await page.$(selector)) {
      console.log(`🟢 Found: ${selector}`);
      await page.click(selector);
      await page.waitForTimeout(3000);
      return { success: true, message: "Clock In successful!" };
    }
  }
  throw new Error("Clock In button not found");
}

async function clockOut(page) {
  console.log("🔎 Searching for Clock Out button...");
  const selectors = [
    "button#timeout",
    "button[onclick*='PunchTimeOut']",
    "button:has-text('Clock Out')",
    "a:has-text('Clock Out')",
  ];

  for (const selector of selectors) {
    if (await page.$(selector)) {
      console.log(`🟢 Found: ${selector}`);
      await page.click(selector);
      await page.waitForTimeout(3000);
      return { success: true, message: "Clock Out successful!" };
    }
  }
  throw new Error("Clock Out button not found");
}

// === API Endpoints ===

// Get existing leave data
app.get("/leave-config", (req, res) => {
  const data = loadLeaveData();
  res.json({ success: true, data, path: LEAVE_DATA_JSON });
});

// Append new leave/holiday dates
app.post("/leave-config", (req, res) => {
  try {
    if (!req.body || typeof req.body !== "object") {
      return res.status(400).json({
        success: false,
        error: "Provide JSON body with 'dates' and/or 'holidays' arrays",
      });
    }

    const updated = saveLeaveData(req.body);
    res.json({
      success: true,
      message: "Leave configuration updated successfully (appended)",
      data: updated,
    });
  } catch (err) {
    console.error("❌ Failed to save leave config:", err);
    res
      .status(500)
      .json({ success: false, error: "Failed to save leave config" });
  }
});

// Clock In API
app.get("/clock-in", async (req, res) => {
  if (await isOnLeaveToday()) {
    return res.json({
      success: false,
      message: "Skipped check-in (on leave or holiday today)",
    });
  }

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    const EMAIL = process.env.HRSTOP_EMAIL;
    const PASSWORD = process.env.HRSTOP_PASSWORD;
    await login(page, EMAIL, PASSWORD);
    const result = await clockIn(page);
    res.json({ ...result, timestamp: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    await browser.close();
  }
});

// Clock Out API
app.get("/clock-out", async (req, res) => {
  if (await isOnLeaveToday()) {
    return res.json({
      success: false,
      message: "Skipped check-out (on leave or holiday today)",
    });
  }

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    const EMAIL = process.env.HRSTOP_EMAIL;
    const PASSWORD = process.env.HRSTOP_PASSWORD;
    await login(page, EMAIL, PASSWORD);
    const result = await clockOut(page);
    res.json({ ...result, timestamp: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    await browser.close();
  }
});

// Health Check
app.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Start Server
app.listen(PORT, () => {
  console.log(`🚀 HRStop API running on port ${PORT}`);
  console.log(`📡 Endpoints:`);
  console.log(`   GET  /clock-in`);
  console.log(`   GET  /clock-out`);
  console.log(`   GET  /leave-config`);
  console.log(`   PUT  /leave-config`);
  console.log(`   GET  /health`);
});
