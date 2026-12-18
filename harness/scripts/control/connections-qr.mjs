import { createRequire } from 'node:module';
import { crc32, deflateSync } from 'node:zlib';

// Use the live CLI's existing encoder, not a web service: the payload is a one-use credential.
const require = createRequire(new URL('../../../packages/rubato-live-cli/package.json', import.meta.url));

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4, 'ascii');
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

export function loadQrEncoder() {
  const QRCode = require('qrcode-terminal/vendor/QRCode');
  const level = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');
  return (text) => {
    const qr = new QRCode(-1, level.M);
    qr.addData(text);
    qr.make();
    const scale = 8, quiet = 4;
    const side = (qr.getModuleCount() + 2 * quiet) * scale;
    const header = Buffer.alloc(13);
    header.writeUInt32BE(side);
    header.writeUInt32BE(side, 4);
    header[8] = 8; // grayscale, one byte per pixel; filter zero in each scanline
    const pixels = Buffer.alloc(side * (side + 1), 255);
    for (let y = 0; y < side; y++) {
      const start = y * (side + 1);
      pixels[start] = 0;
      const row = qr.modules[Math.floor(y / scale) - quiet];
      row?.forEach((dark, i) => {
        const x = start + 1 + (i + quiet) * scale;
        if (dark) pixels.fill(0, x, x + scale);
      });
    }
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
      chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
  };
}
