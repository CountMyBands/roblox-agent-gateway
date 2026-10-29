// Stands in for `rojo serve <project> --address <a> --port <p>` in tests:
// answers GET /api/rojo like Rojo does, after an optional delay.
import fs from "node:fs";
import http from "node:http";

const args = process.argv.slice(2);
const project = args[1];
const port = Number(args[args.indexOf("--port") + 1]);
const name = JSON.parse(fs.readFileSync(project, "utf8")).name;
if (name === "crash") { console.error("Error: Details: the project is broken"); process.exit(1); }
const server = http.createServer((req, res) => {
  if (req.url === "/api/rojo") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ serverVersion: "7.7.1", protocolVersion: 5, projectName: name, expectedPlaceIds: null }));
  }
  res.writeHead(404).end();
});
setTimeout(() => server.listen(port, "127.0.0.1", () => console.log(`Rojo server listening: http://localhost:${port}`)), Number(process.env.FAKE_ROJO_DELAY_MS || 0));
