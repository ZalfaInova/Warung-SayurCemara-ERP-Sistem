// Cloudflare Pages Function — penyimpanan foto produk Warung Sayur Cemara
// Endpoint:
//   GET    /api/product-image?id=<productId>   → file gambar
//   PUT    /api/product-image                  → body: { product_id, data_url }
//   DELETE /api/product-image?id=<productId>   → hapus foto tersimpan
// Database: Cloudflare D1, binding name "DB".
//
// Foto disimpan terpisah dari app_state agar payload state tetap kecil dan
// foto tidak ikut terhapus saat sinkronisasi state.

const MAX_BASE64_LENGTH = 700 * 1024; // ± 525 KB file gambar
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });

let tableReady = false;

async function ensureTable(env) {
  if (tableReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS product_images (
       product_id TEXT PRIMARY KEY,
       data       TEXT NOT NULL,
       mime       TEXT NOT NULL,
       updated_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`
  ).run();
  tableReady = true;
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet({ request, env }) {
  try {
    if (!env.DB) {
      return json({ ok: false, error: 'Binding D1 "DB" belum dikonfigurasi.' }, 500);
    }

    const url = new URL(request.url);
    const productId = (url.searchParams.get('id') || '').trim();
    if (!productId) {
      return json({ ok: false, error: 'Parameter "id" wajib diisi.' }, 400);
    }

    await ensureTable(env);

    const row = await env.DB
      .prepare('SELECT data, mime, updated_at FROM product_images WHERE product_id = ?')
      .bind(productId)
      .first();

    if (!row) {
      return json({ ok: false, error: 'Foto tidak ditemukan.' }, 404);
    }

    const binary = atob(row.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);

    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': row.mime || 'image/jpeg',
        'Content-Length': String(bytes.length),
        'Cache-Control': url.searchParams.has('v')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message ? err.message : err) }, 500);
  }
}

export async function onRequestPut({ request, env }) {
  try {
    if (!env.DB) {
      return json({ ok: false, error: 'Binding D1 "DB" belum dikonfigurasi.' }, 500);
    }

    const body = await request.json().catch(() => null);
    const productId = String(body?.product_id || '').trim();
    const dataUrl = String(body?.data_url || '');

    if (!productId || productId.length > 120) {
      return json({ ok: false, error: 'product_id tidak valid.' }, 400);
    }

    const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) {
      return json({ ok: false, error: 'Format foto harus berupa data URL base64.' }, 400);
    }

    const mime = match[1].toLowerCase();
    const base64 = match[2].replace(/\s/g, '');
    if (!ALLOWED_MIME.has(mime)) {
      return json({ ok: false, error: `Tipe gambar ${mime} tidak didukung.` }, 415);
    }
    if (base64.length > MAX_BASE64_LENGTH) {
      return json(
        { ok: false, error: `Ukuran foto terlalu besar (${Math.round((base64.length * 3) / 4 / 1024)} KB). Maksimal ±525 KB.` },
        413
      );
    }

    try {
      atob(base64);
    } catch {
      return json({ ok: false, error: 'Data base64 tidak valid.' }, 400);
    }

    await ensureTable(env);
    const now = new Date().toISOString();

    await env.DB
      .prepare(
        `INSERT INTO product_images (product_id, data, mime, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(product_id) DO UPDATE SET
           data = excluded.data,
           mime = excluded.mime,
           updated_at = excluded.updated_at`
      )
      .bind(productId, base64, mime, now)
      .run();

    const version = Date.now();
    return json({
      ok: true,
      url: `/api/product-image?id=${encodeURIComponent(productId)}&v=${version}`,
      version,
      bytes: Math.round((base64.length * 3) / 4),
    });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message ? err.message : err) }, 500);
  }
}

export async function onRequestDelete({ request, env }) {
  try {
    if (!env.DB) {
      return json({ ok: false, error: 'Binding D1 "DB" belum dikonfigurasi.' }, 500);
    }

    const productId = (new URL(request.url).searchParams.get('id') || '').trim();
    if (!productId) {
      return json({ ok: false, error: 'Parameter "id" wajib diisi.' }, 400);
    }

    await ensureTable(env);
    await env.DB.prepare('DELETE FROM product_images WHERE product_id = ?').bind(productId).run();
    return json({ ok: true });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message ? err.message : err) }, 500);
  }
}
