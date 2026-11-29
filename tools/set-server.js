// Usage: npm run set-server -- https://huddle-abcd.onrender.com
// Writes the shared server into huddle.config.json so every installer you build uses short Meet-style codes.
const fs = require('fs');
const path = require('path');
const raw = process.argv[2];
if (!raw) {
    console.error('Usage: npm run set-server -- https://your-server.onrender.com');
    process.exit(1);
}
let u;
try {
    u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
} catch {
    console.error(`Not a valid address: ${raw}`);
    process.exit(1);
}
const secure = u.protocol === 'https:' || u.protocol === 'wss:';
const wsUrl = `${secure ? 'wss' : 'ws'}://${u.host}`;
fs.writeFileSync(path.join(__dirname, '..', 'huddle.config.json'), JSON.stringify({ defaultServerUrl: wsUrl }, null, 4) + '\n');
console.log(`Saved. Apps built from now on connect to ${wsUrl}\nNext: npm run make`);
