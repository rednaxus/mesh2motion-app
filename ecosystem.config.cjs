// Dev server under pm2 (see Makefile). The port is fixed: 8810.
// .cjs because package.json sets "type": "module".
const path = require("path");

module.exports = {
  apps: [
    {
      name: "mesh2motion",
      cwd: __dirname,
      script: path.join(__dirname, "node_modules/.bin/vite"),
      args: "--port 8810 --strictPort",
      interpreter: "none",
      autorestart: true,
      max_restarts: 5,
      min_uptime: "5s",
      // vite.config.js opens a browser on start; don't do that on every pm2 restart.
      env: { BROWSER: "none" },
    },
  ],
};
