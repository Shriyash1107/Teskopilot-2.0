
import { createServer } from "node:http";

const html = `
<!DOCTYPE html>
<html>
<head>
  <title>TestPilot Demo Application</title>
</head>
<body>
  <h1>Welcome to TestPilot</h1>

  <p id="status">Waiting for test...</p>

  <button id="run-test">Run Test</button>

  <script>
    document.getElementById("run-test").addEventListener("click", () => {
      document.getElementById("status").textContent =
        "Test executed successfully";

      document.getElementById("run-test").remove();
    });
  </script>
</body>
</html>
`;

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
    });
    res.end(html);
    return;
  }

  res.writeHead(404);
  res.end("Not Found");
});

server.listen(3000, "127.0.0.1", () => {
  console.log("Test application running at http://127.0.0.1:3000");
});