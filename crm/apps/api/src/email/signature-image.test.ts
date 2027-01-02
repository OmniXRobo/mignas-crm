import { describe, expect, it } from 'vitest';
import { bodyWithSignatureImage, readImageInfo, showSize } from './signature-image.js';

function pngHeader(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/** SOI, an APP0 segment, then a baseline frame header: what a camera or editor writes first. */
function jpegHeader(width: number, height: number, marker = 0xc0): Buffer {
  const app0 = Buffer.from([
    0xff,
    0xe0,
    0x00,
    0x10,
    ...Buffer.from('JFIF\0'),
    1,
    1,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
  ]);
  const sof = Buffer.alloc(19);
  sof.set([0xff, marker, 0x00, 0x11, 8], 0);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

describe('signature picture', () => {
  it('reads PNG and JPEG sizes from the bytes', () => {
    expect(readImageInfo(pngHeader(480, 120))).toEqual({
      contentType: 'image/png',
      width: 480,
      height: 120,
    });
    expect(readImageInfo(jpegHeader(640, 200))).toEqual({
      contentType: 'image/jpeg',
      width: 640,
      height: 200,
    });
    // Progressive JPEG.
    expect(readImageInfo(jpegHeader(300, 300, 0xc2))).toMatchObject({ width: 300, height: 300 });
  });

  it('refuses anything else, whatever it is called', () => {
    expect(readImageInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(readImageInfo(Buffer.from('GIF89a\x10\x00\x10\x00', 'latin1'))).toBeNull();
    expect(readImageInfo(Buffer.from([0xff, 0xd8, 0xff]))).toBeNull();
    expect(readImageInfo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00]))).toBeNull();
    expect(readImageInfo(pngHeader(10, 10).subarray(0, 20))).toBeNull();
  });

  it('shows at most 240 pixels wide, in proportion', () => {
    expect(showSize(480, 120)).toEqual({ showWidth: 240, showHeight: 60 });
    expect(showSize(100, 50)).toEqual({ showWidth: 100, showHeight: 50 });
    expect(showSize(2000, 1)).toEqual({ showWidth: 240, showHeight: 1 });
  });

  it('puts the picture under the signature text, above a quote, or at the end', () => {
    const html = (t: string) => `[${t}]`;
    expect(
      bodyWithSignatureImage(
        'Hi\n\n-- \nAmira\nConsultant\n\nOn Monday:\n> x',
        'Amira\nConsultant',
        '<img>',
        html,
      ),
    ).toBe('[Hi\n\n-- \nAmira\nConsultant]<img>[\nOn Monday:\n> x]');
    expect(bodyWithSignatureImage('Hi\n\n-- \nAmira', 'Amira', '<img>', html)).toBe(
      '[Hi\n\n-- \nAmira]<img>',
    );
    // The person took the signature text out: the picture still goes, at the end.
    expect(bodyWithSignatureImage('Just this', 'Amira', '<img>', html)).toBe('[Just this]<img>');
    expect(bodyWithSignatureImage('Hi', '', '<img>', html)).toBe('[Hi]<img>');
  });
});
