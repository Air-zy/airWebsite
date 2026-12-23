const { Readable, pipeline } = require("stream");

// auth lives on the route declaration, see rootRouter.js
module.exports = async (req, res) => { // node fetch gateway
  try {
    const { url, options } = req.body;
    const response = await fetch(url, options);
    res.status(response.status);
    // fetch already unpacked the body, so the packed one's encoding and length are wrong for it
    const packed = response.headers.has("content-encoding");
    response.headers.forEach((value, key) => {
      if (key !== "content-encoding" && !(packed && key === "content-length")) res.setHeader(key, value);
    });
    if (!response.body) return res.end(); // a 204

    const nodeStream = Readable.fromWeb(response.body);
    pipeline(nodeStream, res, (err) => {
      if (err) console.error("Pipeline failed:", err);
    });
  } catch (err) {
    console.log(err)
    res.status(500).json({
      acolyte_error: err.toString()
    });
  }
}