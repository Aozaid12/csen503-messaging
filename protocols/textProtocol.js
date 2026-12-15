// Protocol B: ChatText, our own text protocol over WebSocket
//
// One frame = one line:   COMMAND field1 field2 field3 ...
//   - fields are separated by a single space
//   - fields are POSITIONAL: their order is fixed per command (see FIELDS below),
//     so field names are never sent (smaller than JSON)
//   - a list field is its items joined with commas
//
// Escaping (so the separators can appear inside the text):
//   %  -> %25    space -> %20    ,  -> %2C    newline -> %0A    CR -> %0D
// Everything else (Arabic, | { } " \ ...) is sent as it is.
//
// Example:  SEND ali-17-x1 omar hello%20world
//
// Field prefixes in the table:  #name = number,  [name = list of strings,  name = string

(function (exports) {
  const FIELDS = {
    // client -> server
    register: ['username', 'password'],
    login: ['username', 'password'],
    resume: ['token'],
    logout: [],
    send: ['clientId', 'to', 'text'],
    gsend: ['clientId', '#groupId', 'text'],
    creategroup: ['name', '[members'],
    sync: ['#lastSeq'],
    ping: ['#t'],
    // server -> client
    loginok: ['username', 'token'],
    error: ['text'],
    msg: ['#seq', 'clientId', 'from', 'to', '#groupId', 'text', '#ts'],
    users: ['[all', '[online'],
    group: ['#id', 'name', '[members'],
    synced: ['#lastSeq'],
    pong: ['#t'],
  };

  function escapeField(value) {
    return String(value)
      .replace(/%/g, '%25') // must be first
      .replace(/ /g, '%20')
      .replace(/,/g, '%2C')
      .replace(/\n/g, '%0A')
      .replace(/\r/g, '%0D');
  }

  function unescapeField(value) {
    return value.replace(/%(25|20|2C|0A|0D)/g, function (match, code) {
      return String.fromCharCode(parseInt(code, 16));
    });
  }

  // split "#seq" into kind "#" and name "seq"
  function parseFieldSpec(spec) {
    if (spec[0] === '#' || spec[0] === '[') {
      return { kind: spec[0], name: spec.slice(1) };
    }
    return { kind: '', name: spec };
  }

  function encode(msg) {
    const fields = FIELDS[msg.type];
    if (!fields) throw new Error('unknown type ' + msg.type);

    const parts = [msg.type.toUpperCase()];
    for (const spec of fields) {
      const f = parseFieldSpec(spec);
      const value = msg[f.name];
      if (f.kind === '[') {
        parts.push((value || []).map(escapeField).join(','));
      } else if (value === undefined || value === null) {
        parts.push('');
      } else {
        parts.push(escapeField(value));
      }
    }
    return parts.join(' ');
  }

  function decode(raw) {
    const parts = raw.split(' ');
    const type = parts[0].toLowerCase();
    const fields = FIELDS[type];
    if (!fields) throw new Error('unknown command ' + parts[0]);
    if (parts.length !== fields.length + 1) {
      throw new Error(parts[0] + ' needs ' + fields.length + ' fields, got ' + (parts.length - 1));
    }

    const msg = { type: type };
    fields.forEach(function (spec, i) {
      const f = parseFieldSpec(spec);
      const value = parts[i + 1];
      if (f.kind === '#') {
        const n = Number(value);
        if (value === '' || isNaN(n)) throw new Error(f.name + ' must be a number');
        msg[f.name] = n;
      } else if (f.kind === '[') {
        msg[f.name] = value === '' ? [] : value.split(',').map(unescapeField);
      } else {
        msg[f.name] = unescapeField(value);
      }
    });
    return msg;
  }

  exports.name = 'text';
  exports.FIELDS = FIELDS;
  exports.encode = encode;
  exports.decode = decode;
})(typeof module !== 'undefined' ? module.exports : (window.TextProtocol = {}));
