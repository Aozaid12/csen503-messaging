// Protocol A: one JSON object per frame, "type" says what it is
// used by both the server and the browser
(function (exports) {
  function encode(msg) {
    return JSON.stringify(msg);
  }

  function decode(raw) {
    const msg = JSON.parse(raw);
    if (!msg || typeof msg.type !== 'string') {
      throw new Error('frame has no type');
    }
    return msg;
  }

  exports.name = 'json';
  exports.encode = encode;
  exports.decode = decode;
})(typeof module !== 'undefined' ? module.exports : (window.JsonProtocol = {}));
