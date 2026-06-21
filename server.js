// server.js
require('dotenv').config();

const path = require('path');
const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');

const { createClients } = require('./src/valkeyClient');
const { attachSocketHandlers } = require('./src/socketHandlers');

const PORT = process.env.PORT || 3000;
const INSTANCE_ID = process.env.INSTANCE_ID || 'instance-1';

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, instance: INSTANCE_ID });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const valkey = createClients();
attachSocketHandlers(io, valkey);

server.listen(PORT, () => {
  console.log(`[${INSTANCE_ID}] TriviaSlither listening on http://localhost:${PORT}`);
});

process.on('SIGINT', async () => {
  console.log('\nShutting down...');
  await Promise.allSettled([valkey.main.quit(), valkey.publisher.quit(), valkey.subscriber.quit()]);
  server.close(() => process.exit(0));
});
