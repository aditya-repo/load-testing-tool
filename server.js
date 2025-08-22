const express = require("express");
const ejs = require("ejs");
const path = require("path");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

// Load testing presets
const testPresets = {
  smoke: { connections: 5, duration: 10 },
  load: { connections: 200, duration: 300 },
  stress: { connections: 1000, duration: 120 },
  spike: { connections: 500, duration: 60 },
  soak: { connections: 100, duration: 7200 },
};

// Middleware
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com"],
        scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
        fontSrc: ["'self'", "https://cdnjs.cloudflare.com"],
      },
    },
  })
);
app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
});
app.use(limiter);

// View engine setup
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// Static files
app.use(express.static(path.join(__dirname, "public")));

// Routes
app.get("/", (req, res) => {
  res.render("dashboard");
});

// Load testing endpoint using autocannon
app.post("/api/load-test", async (req, res) => {
  try {
    const {
      url,
      method,
      headers,
      body,
      testType,
      customConnections,
      customDuration,
    } = req.body;

    if (!url || !method) {
      return res.status(400).json({ error: "URL and method are required" });
    }

    // Get preset configuration
    const preset = testPresets[testType] || testPresets.load;
    const connections = customConnections || preset.connections;
    const duration = customDuration || preset.duration;

    // Import autocannon dynamically
    const autocannon = require("autocannon");

    // Prepare autocannon options
    const options = {
      url: url,
      connections: connections,
      duration: duration,
      method: method.toUpperCase(),
      headers: headers || {},
      body: method !== "GET" ? JSON.stringify(body || {}) : undefined,
      timeout: 30,
      pipelining: 1,
      workers: 1,
    };

    console.log("Starting autocannon test with options:", options);

    // Run the test
    const result = await autocannon(options);

    // Process results
    const processedResults = {
      success: true,
      testType: testType,
      config: {
        url: url,
        method: method,
        connections: connections,
        duration: duration,
      },
      results: {
        requests: {
          total: result.requests.total,
          average: Math.round(result.requests.average),
          max: result.requests.max,
          min: result.requests.min,
        },
        throughput: {
          total: result.throughput.total,
          average: Math.round(result.throughput.average),
          max: result.throughput.max,
          min: result.throughput.min,
        },
        latency: {
          average: Math.round(result.latency.average),
          p50: Math.round(result.latency.p50),
          p90: Math.round(result.latency.p90),
          p95: Math.round(result.latency.p95),
          p99: Math.round(result.latency.p99),
          max: Math.round(result.latency.max),
        },
        errors: result.errors || 0,
        timeouts: result.timeouts || 0,
        duration: result.duration,
        startTime: result.start,
        endTime: result.finish,
      },
      timestamp: new Date().toISOString(),
    };

    res.json(processedResults);
  } catch (error) {
    console.error("Load test error:", error);
    res.status(500).json({
      success: false,
      error: error.message,
      timestamp: new Date().toISOString(),
    });
  }
});

// Progress streaming endpoint for live updates
app.post("/api/load-test-stream", (req, res) => {
  const {
    url,
    method,
    headers,
    body,
    testType,
    customConnections,
    customDuration,
  } = req.body;

  if (!url || !method) {
    return res.status(400).json({ error: "URL and method are required" });
  }

  // Set headers for streaming
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  const preset = testPresets[testType] || testPresets.load;
  const connections = customConnections || preset.connections;
  const duration = customDuration || preset.duration;

  const autocannon = require("autocannon");

  const options = {
    url: url,
    connections: connections,
    duration: duration,
    method: method.toUpperCase(),
    headers: headers || {},
    body: method !== "GET" ? JSON.stringify(body || {}) : undefined,
    timeout: 30,
    pipelining: 1,
    workers: 1,
  };

  // Create autocannon instance
  const instance = autocannon(options, (err, result) => {
    if (err) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify({ complete: true, result })}\n\n`);
    }
    res.end();
  });

  // Stream progress updates
  instance.on("tick", (stats) => {
    const progress = {
      type: "progress",
      connections: stats.connections,
      requests: stats.requests,
      throughput: stats.throughput,
      latency: stats.latency,
      errors: stats.errors,
      timeouts: stats.timeouts,
    };
    res.write(`data: ${JSON.stringify(progress)}\n\n`);
  });

  // Handle client disconnect
  req.on("close", () => {
    instance.stop();
  });
});

// Export results endpoint
app.post("/api/export-results", (req, res) => {
  const { results, format } = req.body;

  if (!results) {
    return res.status(400).json({ error: "Results data is required" });
  }

  if (format === "csv") {
    // Convert to CSV format
    const csv = convertToCSV(results);
    res.setHeader("Content-Type", "text/csv");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="load-test-results.csv"'
    );
    res.send(csv);
  } else {
    // JSON format
    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="load-test-results.json"'
    );
    res.json(results);
  }
});

// Helper function to convert results to CSV
function convertToCSV(results) {
  const headers = [
    "Test Type",
    "URL",
    "Method",
    "Connections",
    "Duration",
    "Total Requests",
    "Avg RPS",
    "Max RPS",
    "Avg Latency",
    "P50",
    "P90",
    "P95",
    "P99",
    "Errors",
    "Timeouts",
    "Timestamp",
  ];

  const row = [
    results.testType,
    results.config.url,
    results.config.method,
    results.config.connections,
    results.config.duration,
    results.results.requests.total,
    results.results.requests.average,
    results.results.requests.max,
    results.results.latency.average,
    results.results.latency.p50,
    results.results.latency.p90,
    results.results.latency.p95,
    results.results.latency.p99,
    results.results.errors,
    results.results.timeouts,
    results.timestamp,
  ];

  return [headers.join(","), row.join(",")].join("\n");
}

// Start server
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log("Load testing dashboard ready!");
});
