// the visitor, as the last proxy saw it (trust proxy 1 in server.js). the first X-Forwarded-For entry is whatever the
// client wrote there, cloudflare appends to it rather than replacing it
const getIP = req => req.ip ?? null;

module.exports = {
  getIP,
};
