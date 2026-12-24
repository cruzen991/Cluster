'use strict';
// Lets the app's files run outside the car: their require('./kit/x') resolves to kit/runtime/x (build.py copies the
// kit next to the app on the car). require('../tools/kitpath') first.
const path = require('path');
const Module = require('module'), real = Module._resolveFilename;
const R = path.join(__dirname, '..');
Module._resolveFilename = function (req, parent) {
    if (/^\.\/kit\//.test(req)) return real.call(this, path.join(R, 'kit', 'runtime', req.slice(6)), parent);
    return real.apply(this, arguments);
};
module.exports = R;
