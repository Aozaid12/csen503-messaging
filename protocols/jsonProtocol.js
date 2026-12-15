// Protocol A: JSON over WebSocket
//
// Every WebSocket frame holds exactly one JSON object.
// The "type" field says what kind of message it is, the other fields are named.
// Example: {"type":"send","clientId":"ali-17-x1","to":"omar","text":"hi"}
//
// JSON.stringify already escapes quotes, backslashes and newlines,
// so any text (Arabic, | , { } , \n ...) arrives exactly as it was typed.
//
// This file is used by the server (Node.js) and by the browser client.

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
