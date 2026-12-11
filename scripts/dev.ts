// Starts all four services in one terminal for local development.
// In production each service runs in its own container (see docker-compose.yml).
import { spawn } from 'node:child_process';

const services = [
  { name: 'catalog', port: 4001 },
  { name: 'inventory', port: 4002 },
  { name: 'orders', port: 4003 },
  { name: 'gateway', port: 8080 },
];

const colors = ['\x1b[36m', '\x1b[35m', '\x1b[33m', '\x1b[32m'];

for (const [i, svc] of services.entries()) {
  const child = spawn('npx', ['tsx', 'watch', `services/${svc.name}/server.ts`], {
    env: { ...process.env, PORT: String(svc.port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = `${colors[i]}[${svc.name.padEnd(9)}]\x1b[0m `;
  const print = (data: Buffer) =>
    data
      .toString()
      .trimEnd()
      .split('\n')
      .forEach((line) => console.log(prefix + line));
  child.stdout.on('data', print);
  child.stderr.on('data', print);
}

console.log('Gateway: http://localhost:8080  (API key: dev-key)');
