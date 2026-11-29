import { db, storage } from 'hatchable';

export const access = 'admin';
export const methods = ['GET'];

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export default async function (req, res) {
  try {
    const blockId = String(req.query?.blockId || '').trim().toLowerCase();
    const face = String(req.query?.face || '*').trim().toLowerCase();
    if (!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(blockId) || blockId.length > 128) {
      return res.status(400).json({ error: 'A valid custom block ID is required.' });
    }
    if (!['*', 'all', 'side', 'up', 'down', 'top', 'bottom', 'north', 'east', 'south', 'west'].includes(face)) {
      return res.status(400).json({ error: 'The requested texture face is invalid.' });
    }

    const result = await db.query(
      'SELECT texture_keys FROM custom_blocks WHERE block_id = $1',
      [blockId]
    );
    const keys = result.rows[0]?.texture_keys;
    if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
      return res.status(404).json({ error: 'Custom block texture not found.' });
    }

    const sideFace = ['north', 'east', 'south', 'west'].includes(face);
    const key = keys[face] ||
      (face === 'top' ? keys.up : null) ||
      (face === 'bottom' ? (keys.down || keys.up || keys.top) : null) ||
      (sideFace ? keys.side : null) ||
      keys['*'] ||
      keys.all ||
      Object.values(keys)[0];
    if (!key) return res.status(404).json({ error: 'Custom block texture not found.' });

    const file = await storage.get(key);
    if (!file?.buffer?.byteLength) {
      return res.status(404).json({ error: 'Custom block texture is unavailable.' });
    }
    const contentType = String(file.contentType || '').toLowerCase();
    if (!IMAGE_TYPES.has(contentType)) {
      return res.status(415).json({ error: 'Unsupported custom block texture type.' });
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(file.buffer.byteLength));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(Buffer.from(file.buffer));
  } catch (error) {
    console.error('custom-block-texture route failed', error);
    return res.status(500).json({ error: 'The custom block texture could not be loaded.' });
  }
}