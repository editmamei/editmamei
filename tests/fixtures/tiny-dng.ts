/** An uncompressed 16-bit DNG of one flat gray, as small as a raw decoder takes. */
export function tinyDng(width = 64, height = 48): Buffer {
  const data = Buffer.alloc(width * height * 2);
  for (let i = 0; i < width * height; i++) data.writeUInt16LE(12000, i * 2);
  const model = Buffer.from('Test Camera\0', 'latin1');
  type Tag = [id: number, type: 1 | 2 | 3 | 4 | 10, values: number[] | Buffer];
  const identity = [1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1];
  const tags: Tag[] = [
    [254, 4, [0]],
    [256, 4, [width]],
    [257, 4, [height]],
    [258, 3, [16]],
    [259, 3, [1]],
    [262, 3, [32803]],
    [271, 2, Buffer.from('Test\0', 'latin1')],
    [272, 2, model],
    [273, 4, [0]],
    [274, 3, [1]],
    [277, 3, [1]],
    [278, 4, [height]],
    [279, 4, [data.length]],
    [33421, 3, [2, 2]],
    [33422, 1, [0, 1, 1, 2]],
    [50706, 1, [1, 4, 0, 0]],
    [50708, 2, model],
    [50721, 10, identity],
    [50778, 3, [21]],
  ];
  const size = { 1: 1, 2: 1, 3: 2, 4: 4, 10: 4 } as const;
  const bytes = ([, type, values]: Tag): Buffer => {
    if (Buffer.isBuffer(values)) return values;
    const b = Buffer.alloc(values.length * size[type]);
    values.forEach((v, i) => b.writeUIntLE(v, i * size[type], size[type]));
    return b;
  };
  const head = 8 + 2 + tags.length * 12 + 4;
  const more: Buffer[] = [];
  const place = (b: Buffer): number => {
    const at = head + more.reduce((n, m) => n + m.length, 0);
    more.push(b.length % 2 ? Buffer.concat([b, Buffer.alloc(1)]) : b);
    return at;
  };
  const pixels = place(data);
  const ifd = Buffer.alloc(head);
  ifd.write('II*\0', 0, 'latin1');
  ifd.writeUInt32LE(8, 4);
  ifd.writeUInt16LE(tags.length, 8);
  tags.forEach((tag, i) => {
    const at = 10 + i * 12;
    const b = tag[0] === 273 ? bytes([273, 4, [pixels]]) : bytes(tag);
    ifd.writeUInt16LE(tag[0], at);
    ifd.writeUInt16LE(tag[1], at + 2);
    // A signed rational is two numbers.
    ifd.writeUInt32LE(b.length / (tag[1] === 10 ? 8 : size[tag[1]]), at + 4);
    if (b.length <= 4) b.copy(ifd, at + 8);
    else ifd.writeUInt32LE(place(b), at + 8);
  });
  return Buffer.concat([ifd, ...more]);
}
