const express = require("express");
const { chromium } = require("playwright");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Helper function to login
async function login(page, email, password) {
  console.log("🔵 Opening HRStop portal...");
  await page.goto("https://ccube.hrstop.com/");

  await page.waitForSelector("input[name='Email'], #Email", { timeout: 15000 });

  console.log("🔵 Logging in...");
  await page.fill("input[name='Email'], #Email", email);
  await page.fill("input[name='Password'], #Password", password);

  const postClickWaiters = [
    page.waitForNavigation({ waitUntil: "networkidle", timeout: 15000 }).catch(() => null),
    page.waitForSelector(".validation-summary-errors li, .validation-summary-errors span, .field-validation-error span:not(.field-validation-valid), .alert-danger, .text-danger, .error-message", { timeout: 12000 }).catch(() => null)
  ];

  await Promise.all([
    page.click("button[type='submit'], input[type='submit'], .btn-primary"),
    Promise.race(postClickWaiters)
  ]);

  const currentUrl = page.url();
  const loginErrorSelectors = [
    "text=Invalid username",
    "text=Invalid email",
    "text=Invalid password",
    "text=incorrect username",
    "text=incorrect password",
    ".validation-summary-errors li",
    ".validation-summary-errors span",
    ".alert-danger",
    ".text-danger",
    ".error-message",
    ".field-validation-error span:not(.field-validation-valid)"
  ];

  let loginErrorMessage = "";
  for (const selector of loginErrorSelectors) {
    const element = await page.$(selector);
    if (element) {
      loginErrorMessage = ((await element.textContent()) || "").trim();
      if (loginErrorMessage) break;
    }
  }

  const loginFormStillVisible = await page.$("#LoginForm");

  const loginFailed =
    loginFormStillVisible ||
    currentUrl.toLowerCase().includes("login") ||
    /invalid|incorrect|error/i.test(loginErrorMessage);

  if (loginFailed) {
    throw new Error(`Login failed: ${loginErrorMessage || "Check your credentials"}`);
  }

  console.log("🟢 Logged in!");

  // Navigate to Dashboard (if not auto redirect)
  if (!page.url().includes("Index")) {
    await page.goto("https://ccube.hrstop.com/Dashboard/Index");
    await page.waitForTimeout(2000);
  }

  return true;
}

// Clock In function
async function clockIn(page) {
  console.log("🔎 Searching for Clock In button...");

  const selectors = [
    "button#timein",
    "button[onclick*='PunchTimeIn']",
    "button:has-text('Clock In')",
    "button:has-text('Punch In')",
    "a:has-text('Clock In')",
    "[data-handler='PunchTimeIn']"
  ];

  let clicked = false;
  let usedSelector = "";

  for (const selector of selectors) {
    if (await page.$(selector)) {
      console.log(`🟢 Button found: ${selector}`);
      await page.click(selector);
      clicked = true;
      usedSelector = selector;
      break;
    }
  }

  if (!clicked) {
    throw new Error("Clock-In button not found");
  }

  await page.waitForTimeout(3000);

  // Check for confirmation message
  const success = await page.$("text=Success, text=Clock In, text=Punched");

  return {
    success: !!success,
    message: success ? "Successfully clocked in!" : "Clock In clicked, but success message not detected"
  };
}

// Clock Out function
async function clockOut(page) {
  console.log("🔎 Searching for Clock Out button...");

  const selectors = [
    "button#timeout",
    "button[onclick*='PunchTimeOut']",
    "button:has-text('Clock Out')",
    "button:has-text('Punch Out')",
    "a:has-text('Clock Out')",
    "[data-handler='PunchTimeOut']"
  ];

  let clicked = false;
  let usedSelector = "";

  for (const selector of selectors) {
    if (await page.$(selector)) {
      console.log(`🟢 Button found: ${selector}`);
      await page.click(selector);
      clicked = true;
      usedSelector = selector;
      break;
    }
  }

  if (!clicked) {
    throw new Error("Clock-Out button not found");
  }

  await page.waitForTimeout(3000);

  // Check for confirmation message
  const success = await page.$("text=Success, text=Clock Out, text=Punched");

  return {
    success: !!success,
    message: success ? "Successfully clocked out!" : "Clock Out clicked, but success message not detected"
  };
}

// Clock In API endpoint
app.get("/clock-in", async (req, res) => {
  const browser = await chromium.launch({
    headless: true,
  });

  const page = await browser.newPage();

  // Get credentials from environment or request body
  const EMAIL = req.body.email || process.env.HRSTOP_EMAIL;
  const PASSWORD = req.body.password || process.env.HRSTOP_PASSWORD;

  if (!EMAIL || !PASSWORD) {
    await browser.close();
    return res.status(400).json({
      success: false,
      error: "Email and password are required. Set HRSTOP_EMAIL and HRSTOP_PASSWORD environment variables or provide in request body."
    });
  }

  try {
    await login(page, EMAIL, PASSWORD);
    const result = await clockIn(page);

    await browser.close();

    res.json({
      success: result.success,
      message: result.message,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    await browser.close();
    console.error("❌ ERROR:", err);
    res.status(500).json({
      success: false,
      error: err.message || "An error occurred during clock in"
    });
  }
});

// Clock Out API endpoint
app.get("/clock-out", async (req, res) => {
  const browser = await chromium.launch({
    headless: true,
  });

  const page = await browser.newPage();

  // Get credentials from environment or request body
  const EMAIL = req.body.email || process.env.HRSTOP_EMAIL;
  const PASSWORD = req.body.password || process.env.HRSTOP_PASSWORD;

  if (!EMAIL || !PASSWORD) {
    await browser.close();
    return res.status(400).json({
      success: false,
      error: "Email and password are required. Set HRSTOP_EMAIL and HRSTOP_PASSWORD environment variables or provide in request body."
    });
  }

  try {
    await login(page, EMAIL, PASSWORD);
    const result = await clockOut(page);

    await browser.close();

    res.json({
      success: result.success,
      message: result.message,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    await browser.close();
    console.error("❌ ERROR:", err);
    res.status(500).json({
      success: false,
      error: err.message || "An error occurred during clock out"
    });
  }
});

// Health check endpoint
app.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 HRStop API server running on port ${PORT}`);
  console.log(`📡 Endpoints available:`);
  console.log(`   GET  http://localhost:${PORT}/clock-in`);
  console.log(`   GET  http://localhost:${PORT}/clock-out`);
  console.log(`   GET  http://localhost:${PORT}/health`);
});
