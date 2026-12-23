const fs = require('fs');

const serverInfo = require('./serverInfo.js')
const config = require('../../config/default.json');
const logStream = fs.createWriteStream(
  config.log.file,
  { flags: 'a' }
);

// without a listener a failed write (a full disk) stops node
logStream.on('error', err => console.error('[log]', err.message));

const { getIP } = require('../ip_utils.js');

module.exports = (req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      serverInfo.requestsReceived += 1;
      const duration = Date.now() - start;
      const line = [
          getIP(req),
          new Date().toISOString(),
          req.method,
          req.originalUrl.slice(0, 500),
          res.statusCode,
          `${duration}ms`,
          req.headers['user-agent']?.slice(0, 500)
      ].join(' ') + '\n';

      //process.stdout.write(line);
      logStream.write(line);
    });

    const host = req.hostname.toLowerCase(); // TODO remove this later on after moving the google domain thingy
    if (host === 'airzy.glitch.me' || host === 'airzy1.koyeb.app') {
      return res.redirect(301, 'https://airzy.ca' + req.originalUrl);
    }

    next();
};
