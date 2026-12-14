require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { Pool } = require('pg');
const nodemailer = require('nodemailer');
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.redirect('/pos.html'));
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: false }
});
const mailer = (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD)
  ? nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD
      }
    })
  : null;
async function sendEmail(to, subject, html) {
  if (!mailer || !to) return false;
  try {
    await mailer.sendMail({
      from: `"Career Dekho Smart Pharmacy" <${process.env.GMAIL_USER}>`,
      to,
      subject,
      html
    });
    return true;
  } catch (err) {
    console.error('Gmail Send Error:', err.message);
    return false;
  }
}
function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
async function initDatabase() {
  const sql = fs.readFileSync(path.join(__dirname, 'database.sql'), 'utf8');
  await pool.query(sql);
  await pool.query(`
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS upi_id VARCHAR(120);
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS upi_qr_data TEXT;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS bank_name VARCHAR(150);
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS bank_account_no VARCHAR(60);
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS bank_ifsc VARCHAR(30);
  `);
  await pool.query(`
    INSERT INTO system_settings (key, value) VALUES ('active_ai_provider', 'gemini')
    ON CONFLICT (key) DO NOTHING;
  `);
  const tenantCheck = await pool.query('SELECT id FROM tenants LIMIT 1');
  if (tenantCheck.rowCount === 0) {
    const tRes = await pool.query(
      `INSERT INTO tenants (store_code, store_name, address, city_state_pin, phone, email, gstin, drug_license_no, upi_id, setup_completed)
       VALUES ('CD-DEMO-01', 'Arogya Medical & Pharmacy', 'Shop 12, Main Market', 'New Delhi - 110001', '9876543210', 'demo@careerdekho.in', '07AAACA1234A1Z5', 'DL-20/21-984521', 'arogyapharmacy@upi', TRUE)
       RETURNING id`
    );
    const tenantId = tRes.rows[0].id;
    await pool.query(
      `INSERT INTO terminal_licenses (tenant_id, license_key, role)
       VALUES ($1, 'CD-KEY-DEMO-2026', 'FULL_ADMIN')`,
      [tenantId]
    );
    const meds = [
      ['Augmentin 625 Duo', 'GSK', 'Amoxicillin 500mg + Clavulanic Acid 125mg', 'Bacterial Infection / Fever', 'H1', false, 'GSK01', '01/2026', '2028-03-01', 280, 10, 0],
      ['Moxikind-CV 625 Tab', 'Mankind Pharma', 'Amoxicillin 500mg + Clavulanic Acid 125mg', 'Bacterial Infection / Fever', 'H1', false, 'MK9042', '05/2026', '2028-04-30', 220, 10, 60],
      ['Dolo 650 Tab', 'Micro Labs', 'Paracetamol 650mg', 'Antipyretic / Fever & Pain', 'NONE', false, 'DL4412', '06/2026', '2028-06-30', 32, 15, 150],
      ['Nimesulide + Paracetamol FDC', 'Sample Co', 'Nimesulide 100mg + Paracetamol 325mg', 'Pain Relief', 'H', true, 'BN001', '01/2026', '2027-12-31', 45, 10, 10]
    ];
    for (const m of meds) {
      const mRes = await pool.query(
        `INSERT INTO medicines_master (brand_name, manufacturer, salt_composition, therapeutic_use, schedule_type, is_banned_cdsco)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [m[0], m[1], m[2], m[3], m[4], m[5]]
      );
      await pool.query(
        `INSERT INTO inventory_batches (tenant_id, medicine_id, batch_no, mfg_date, exp_date, mrp, strip_size, available_units)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [tenantId, mRes.rows[0].id, m[6], m[7], m[8], m[9], m[10], m[11]]
      );
    }
  }
  console.log('PostgreSQL tables & seed verified.');
}
io.on('connection', (socket) => {
  socket.on('join_store', (storeCode) => {
    if (storeCode) socket.join(storeCode);
  });
  socket.on('prescription_photo_captured', (payload) => {
    if (!payload?.storeCode) return;
    io.to(payload.storeCode).emit('prescription_synced', {
      imageBase64: payload.imageBase64,
      capturedAt: new Date().toISOString(),
      source: payload.source || 'Mobile App'
    });
  });
});
app.post('/api/license/activate', async (req, res) => {
  try {
    const { licenseKey, hardwareFingerprint } = req.body;
    if (!licenseKey || !hardwareFingerprint) {
      return res.status(400).json({ error: 'License Key aur Hardware Fingerprint zaroori hai.' });
    }
    const q = await pool.query(
      `SELECT tl.*, t.store_code, t.store_name, t.logo_url, t.address, t.city_state_pin,
              t.phone, t.email, t.gstin, t.drug_license_no,
              t.upi_id, t.upi_qr_data, t.bank_name, t.bank_account_no, t.bank_ifsc,
              t.setup_completed, t.subscription_status
       FROM terminal_licenses tl
       JOIN tenants t ON tl.tenant_id = t.id
       WHERE tl.license_key = $1`,
      [licenseKey.trim()]
    );
    if (q.rowCount === 0) return res.status(404).json({ error: 'Invalid License Key.' });
    const lic = q.rows[0];
    if (!lic.is_active || lic.subscription_status !== 'ACTIVE') {
      return res.status(403).json({ error: 'License suspended or inactive.' });
    }
    if (!lic.hardware_fingerprint) {
      await pool.query(
        `UPDATE terminal_licenses SET hardware_fingerprint = $1, last_heartbeat = NOW() WHERE id = $2`,
        [hardwareFingerprint, lic.id]
      );
    } else if (lic.hardware_fingerprint !== hardwareFingerprint) {
      return res.status(403).json({
        error: 'HARDWARE LOCK BLOCKED: Yeh license dusre device se locked hai. Reset ke liye Career Dekho Super Admin se sampark karein.'
      });
    } else {
      await pool.query(`UPDATE terminal_licenses SET last_heartbeat = NOW() WHERE id = $1`, [lic.id]);
    }
    const offlinePayload = {
      tenantId: lic.tenant_id,
      storeCode: lic.store_code,
      role: lic.role,
      hardwareFingerprint,
      exp: Date.now() + 24 * 60 * 60 * 1000
    };
    const secret = process.env.SUPER_ADMIN_SECRET || 'fallback-secret';
    const offlineToken = Buffer.from(JSON.stringify(offlinePayload)).toString('base64') + '.' +
      crypto.createHmac('sha256', secret).update(JSON.stringify(offlinePayload)).digest('hex');
    res.json({
      authorized: true,
      offlineToken,
      license: { id: lic.id, role: lic.role, tenantId: lic.tenant_id, storeCode: lic.store_code },
      store: {
        storeCode: lic.store_code,
        storeName: lic.store_name,
        logoUrl: lic.logo_url,
        address: lic.address,
        cityStatePin: lic.city_state_pin,
        phone: lic.phone,
        email: lic.email,
        gstin: lic.gstin,
        drugLicenseNo: lic.drug_license_no,
        upiId: lic.upi_id,
        upiQrData: lic.upi_qr_data,
        bankName: lic.bank_name,
        bankAccountNo: lic.bank_account_no,
        bankIfsc: lic.bank_ifsc,
        setupCompleted: lic.setup_completed
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.put('/api/store/profile/:tenantId', async (req, res) => {
  try {
    const {
      storeName, logoUrl, address, cityStatePin, phone, email, gstin, drugLicenseNo,
      upiId, upiQrData, bankName, bankAccountNo, bankIfsc
    } = req.body;
    const tenantId = req.params.tenantId;
    const upd = await pool.query(
      `UPDATE tenants
       SET store_name=$1, logo_url=$2, address=$3, city_state_pin=$4, phone=$5, email=$6,
           gstin=$7, drug_license_no=$8, upi_id=$9, upi_qr_data=$10, bank_name=$11,
           bank_account_no=$12, bank_ifsc=$13, setup_completed=TRUE
       WHERE id=$14 RETURNING *`,
      [storeName, logoUrl || '', address, cityStatePin, phone, email, gstin, drugLicenseNo,
       upiId || '', upiQrData || '', bankName || '', bankAccountNo || '', bankIfsc || '', tenantId]
    );
    await pool.query(`INSERT INTO audit_logs (tenant_id, action) VALUES ($1, $2)`, [
      tenantId, `Store profile & UPI/Bank updated: ${storeName}`
    ]);
    res.json({ success: true, store: upd.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
async function callMultiAI(imageBase64, promptText) {
  const setting = await pool.query(`SELECT value FROM system_settings WHERE key='active_ai_provider'`);
  const provider = setting.rows[0]?.value || 'gemini';
  const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
  if (provider === 'openai' && process.env.OPENAI_API_KEY) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${cleanBase64}` } }
          ]
        }]
      })
    });
    const d = await r.json();
    const txt = d?.choices?.[0]?.message?.content;
    if (txt) return JSON.parse(txt);
  }
  if (process.env.GEMINI_API_KEY) {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [{ text: promptText }, { inline_data: { mime_type: 'image/jpeg', data: cleanBase64 } }]
          }],
          generationConfig: { response_mime_type: 'application/json' }
        })
      }
    );
    const d = await r.json();
    const txt = d?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (txt) return JSON.parse(txt);
  }
  return null;
}
app.post('/api/ocr/prescription', async (req, res) => {
  try {
    const { imageBase64, tenantId } = req.body;
    if (!imageBase64) return res.status(400).json({ error: 'Image required' });
    const prompt = `Extract Indian medical prescription as strict JSON:
    {"patient":{"name":"","age":"","gender":"","mobile":"","email":""},"doctor":{"name":"","clinic":"","regNo":""},"medicines":[{"brandName":"","dosage":"1-0-1","totalQty":10}]}`;
    let extracted = null;
    try { extracted = await callMultiAI(imageBase64, prompt); } catch (e) { console.error(e); }
    if (!extracted) {
      extracted = {
        patient: { name: 'Ramesh Sharma', age: '42', gender: 'Male', mobile: '9811001122', email: '' },
        doctor: { name: 'Dr. A. K. Verma', clinic: 'City Care Clinic', regNo: 'MCI-48291' },
        medicines: [
          { brandName: 'Augmentin 625 Duo', dosage: '1-0-1', totalQty: 10 },
          { brandName: 'Dolo 650 Tab', dosage: 'SOS', totalQty: 15 }
        ]
      };
    }
    const enriched = [];
    for (const med of extracted.medicines) {
      const firstWord = (med.brandName || '').split(' ')[0];
      const invQ = await pool.query(
        `SELECT ib.id as batch_id, ib.batch_no, ib.mfg_date, ib.exp_date, ib.hsn_code, ib.gst_percent,
                ib.mrp, ib.strip_size, ib.available_units, mm.*
         FROM medicines_master mm
         JOIN inventory_batches ib ON ib.medicine_id = mm.id
         WHERE ib.tenant_id = $1 AND mm.brand_name ILIKE $2 AND ib.exp_date >= CURRENT_DATE
         ORDER BY ib.exp_date ASC LIMIT 1`,
        [tenantId || 1, `%${firstWord}%`]
      );
      if (invQ.rowCount === 0) {
        enriched.push({ ...med, status: 'NOT_FOUND', substitutes: [] });
        continue;
      }
      const row = invQ.rows[0];
      let substitutes = [];
      if (!row.is_banned_cdsco && row.available_units < med.totalQty) {
        const subQ = await pool.query(
          `SELECT ib.id as batch_id, ib.batch_no, ib.mfg_date, ib.exp_date, ib.hsn_code, ib.gst_percent,
                  ib.mrp, ib.strip_size, ib.available_units, mm.*
           FROM medicines_master mm
           JOIN inventory_batches ib ON ib.medicine_id = mm.id
           WHERE ib.tenant_id = $1 AND mm.salt_composition = $2 AND mm.id != $3
             AND mm.is_banned_cdsco = FALSE AND ib.available_units >= $4 AND ib.exp_date >= CURRENT_DATE
           ORDER BY ib.exp_date ASC`,
          [tenantId || 1, row.salt_composition, row.id, med.totalQty]
        );
        substitutes = subQ.rows;
      }
      enriched.push({
        ...med,
        batchId: row.batch_id,
        matchedBrand: row.brand_name,
        manufacturer: row.manufacturer,
        salt: row.salt_composition,
        use: row.therapeutic_use,
        schedule: row.schedule_type,
        isBanned: row.is_banned_cdsco,
        batchNo: row.batch_no,
        mfg: row.mfg_date,
        exp: row.exp_date.toISOString().split('T')[0],
        hsn: row.hsn_code,
        gst: Number(row.gst_percent),
        mrp: Number(row.mrp),
        stripSize: row.strip_size,
        availableUnits: row.available_units,
        status: row.is_banned_cdsco ? 'BANNED_CDSCO' : (row.available_units >= med.totalQty ? 'IN_STOCK' : 'OUT_OF_STOCK'),
        substitutes
      });
    }
    res.json({ ...extracted, medicines: enriched });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.post('/api/ocr/purchase-bill', async (req, res) => {
  try {
    const { imageBase64, tenantId } = req.body;
    const prompt = `Extract distributor purchase invoice items as strict JSON:
    {"items":[{"brandName":"","manufacturer":"","salt":"","use":"","batchNo":"","mfgDate":"06/2026","expDate":"2028-06-30","mrp":100,"purchaseRate":72,"stripSize":10,"stripsQty":10,"gst":12}]}`;
    let parsed = null;
    try { parsed = await callMultiAI(imageBase64, prompt); } catch (e) {}
    if (!parsed) {
      parsed = {
        items: [{
          brandName: 'Pan-D Capsule', manufacturer: 'Alkem', salt: 'Pantoprazole 40mg + Domperidone 30mg',
          use: 'Acidity / Gastric', batchNo: 'PD991', mfgDate: '06/2026', expDate: '2028-06-30',
          mrp: 199, purchaseRate: 145, stripSize: 15, stripsQty: 5, gst: 12
        }]
      };
    }
    for (const item of parsed.items) {
      const mRes = await pool.query(
        `INSERT INTO medicines_master (brand_name, manufacturer, salt_composition, therapeutic_use)
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [item.brandName, item.manufacturer, item.salt, item.use || 'General Medicine']
      );
      await pool.query(
        `INSERT INTO inventory_batches (tenant_id, medicine_id, batch_no, mfg_date, exp_date, gst_percent, purchase_rate, mrp, strip_size, available_units)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [tenantId || 1, mRes.rows[0].id, item.batchNo, item.mfgDate, item.expDate, item.gst || 12, item.purchaseRate, item.mrp, item.stripSize || 10, (item.stripsQty || 1) * (item.stripSize || 10)]
      );
    }
    res.json({ success: true, addedCount: parsed.items.length, items: parsed.items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.post('/api/invoices', async (req, res) => {
  const { tenantId, patient, doctor, items, verifiedByPharmacist, paymentMode } = req.body;
  if (!verifiedByPharmacist) {
    return res.status(400).json({ error: 'Pharmacist Verification mandatory.' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Kam se kam 1 valid in-stock medicine select karein.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let grandTotal = 0;
    let totalGst = 0;
    const finalItems = [];
    for (const item of items) {
      const bRes = await client.query(
        `SELECT ib.*, mm.is_banned_cdsco, mm.schedule_type
         FROM inventory_batches ib
         JOIN medicines_master mm ON ib.medicine_id = mm.id
         WHERE ib.id = $1 FOR UPDATE`,
        [item.batchId]
      );
      if (bRes.rowCount === 0) throw new Error(`Batch not found for ${item.brandName}`);
      const batch = bRes.rows[0];
      if (batch.is_banned_cdsco) throw new Error(`CDSCO BANNED: ${item.brandName}`);
      if (batch.available_units < item.qty) throw new Error(`Insufficient stock for ${item.brandName}`);
      await client.query(
        `UPDATE inventory_batches SET available_units = available_units - $1 WHERE id = $2`,
        [item.qty, item.batchId]
      );
      const lineTotal = Number(((Number(batch.mrp) / batch.strip_size) * item.qty).toFixed(2));
      const gstAmt = Number((lineTotal * Number(batch.gst_percent) / (100 + Number(batch.gst_percent))).toFixed(2));
      grandTotal += lineTotal;
      totalGst += gstAmt;
      finalItems.push({ ...item, lineTotal, gstAmt });
    }
    const invoiceNo = 'INV-' + Date.now().toString().slice(-7);
    const publicToken = crypto.randomBytes(12).toString('hex');
    const taxableAmount = Number((grandTotal - totalGst).toFixed(2));
    await client.query(
      `INSERT INTO invoices (tenant_id, invoice_no, public_token, customer_name, customer_age_gender, customer_mobile, customer_email, doctor_name, doctor_reg_no, payment_mode, items_json, taxable_amount, gst_amount, total_amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [tenantId || 1, invoiceNo, publicToken, patient?.name, `${patient?.age || ''}/${patient?.gender || ''}`,
       patient?.mobile, patient?.email, doctor?.name, doctor?.regNo, paymentMode || 'CASH',
       JSON.stringify(finalItems), taxableAmount, totalGst.toFixed(2), grandTotal.toFixed(2)]
    );
    for (const fi of finalItems) {
      if (fi.schedule === 'H1') {
        await client.query(
          `INSERT INTO schedule_h1_register (tenant_id, invoice_no, doctor_reg_no, patient_details, medicine_name, quantity)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [tenantId || 1, invoiceNo, doctor?.regNo || 'N/A', `${patient?.name} (${patient?.mobile})`, fi.matchedBrand || fi.brandName, fi.qty]
        );
      }
    }
    if (paymentMode === 'UDHAAR') {
      await client.query(
        `INSERT INTO udhaar_ledger (tenant_id, customer_name, customer_mobile, invoice_no, entry_type, amount)
         VALUES ($1,$2,$3,$4,'DEBIT',$5)`,
        [tenantId || 1, patient?.name || 'Customer', patient?.mobile || '0000000000', invoiceNo, grandTotal.toFixed(2)]
      );
    }
    await client.query('COMMIT');
    const billUrl = `${req.protocol}://${req.get('host')}/bill/${publicToken}`;
    let emailed = false;
    if (patient?.email) {
      emailed = await sendEmail(
        patient.email,
        `Your Pharmacy Bill (${invoiceNo})`,
        `<p>Namaste <strong>${escapeHtml(patient.name || 'Customer')}</strong>,</p>
         <p>Aapka digital pharmacy bill taiyar hai. Bill dekhne aur print karne ke liye neeche diye link par click karein:</p>
         <p><a href="${billUrl}" style="background:#0f766e;color:#fff;padding:10px 18px;text-decoration:none;border-radius:6px;display:inline-block;">View & Print Bill</a></p>
         <p>Direct Link: ${billUrl}</p>
         <hr/><small>Powered by Career Dekho Private Limited</small>`
      );
    }
    res.json({ success: true, invoiceNo, billUrl, emailed });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally {
    client.release();
  }
});
app.get('/bill/:token', async (req, res) => {
  const q = await pool.query(
    `SELECT i.*, t.store_name, t.logo_url, t.address, t.city_state_pin, t.phone,
            t.email as store_email, t.gstin, t.drug_license_no,
            t.upi_id, t.upi_qr_data, t.bank_name, t.bank_account_no, t.bank_ifsc
     FROM invoices i JOIN tenants t ON i.tenant_id = t.id WHERE i.public_token = $1`,
    [req.params.token]
  );
  if (q.rowCount === 0) return res.status(404).send('<h2>Invoice Not Found</h2>');
  const inv = q.rows[0];
  const items = inv.items_json;
  const rowsHtml = items.map((item, idx) => {
    const cgst = (Number(item.gstAmt || 0) / 2).toFixed(2);
    const subNote = item.substitutedFrom
      ? `<tr><td colspan="6" style="background:#fff7db;border-left:4px solid #d97706;padding:8px;font-size:13px;">
          <strong>Substitute Note:</strong> Doctor द्वारा लिखी गई मूल दवा (<strong>${escapeHtml(item.substitutedFrom)}</strong>) उपलब्ध न होने के कारण, ग्राहक की सहमति से समान फॉर्मूले (Same Salt Composition) वाली दूसरी कंपनी की यह दवा दी गई है।
          <em>(Substituted with equivalent salt composition upon customer consent.)</em>
         </td></tr>` : '';
    return `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${escapeHtml(item.matchedBrand || item.brandName)}</strong><br/>
            <small>Mfg: ${escapeHtml(item.manufacturer)} | Batch: ${escapeHtml(item.batchNo)}<br/>
            Mfg: ${escapeHtml(item.mfg)} | Exp: ${escapeHtml(item.exp)} | HSN: ${escapeHtml(item.hsn)}</small></td>
        <td><strong>${escapeHtml(item.salt)}</strong><br/><small style="color:#0f5132;">Use: ${escapeHtml(item.use)}</small></td>
        <td>${item.qty}</td>
        <td>₹${Number(item.mrp).toFixed(2)}<br/><small>(CGST ₹${cgst} + SGST ₹${cgst})</small></td>
        <td><strong>₹${Number(item.lineTotal).toFixed(2)}</strong></td>
      </tr>${subNote}`;
  }).join('');
  const validQr = /^(data:image\/(png|jpeg|jpg|webp|gif);base64,|https?:\/\/)/i.test(inv.upi_qr_data || '');
  const paymentBoxHtml = (validQr || inv.upi_id || inv.bank_account_no) ? `
    <div style="margin-top:16px;padding:12px;border:1px solid #cbd5e1;border-radius:8px;display:flex;justify-content:space-between;align-items:center;gap:14px;background:#f8fafc;">
      <div style="font-size:13px;">
        <strong style="color:#0f4c5c;">Pay Directly to Pharmacy (UPI / Bank Transfer):</strong><br/>
        ${inv.upi_id ? `UPI ID: <strong>${escapeHtml(inv.upi_id)}</strong><br/>` : ''}
        ${inv.bank_name ? `Bank: ${escapeHtml(inv.bank_name)}<br/>` : ''}
        ${inv.bank_account_no ? `A/C No: <strong>${escapeHtml(inv.bank_account_no)}</strong> | IFSC: <strong>${escapeHtml(inv.bank_ifsc)}</strong>` : ''}
      </div>
      ${validQr ? `<div style="text-align:center;"><img src="${escapeHtml(inv.upi_qr_data)}" style="height:105px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;padding:4px;"/><br/><small>Scan & Pay</small></div>` : ''}
    </div>` : '';
  res.send(`<!DOCTYPE html>
  <html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Invoice ${escapeHtml(inv.invoice_no)}</title>
  <style>
    body{font-family:'Segoe UI',sans-serif;background:#f1f5f9;padding:18px;margin:0;color:#1e293b}
    .actions{max-width:850px;margin:0 auto 12px;display:flex;justify-content:space-between;align-items:center}
    .btn{background:#0f766e;color:#fff;border:none;padding:10px 18px;border-radius:6px;cursor:pointer;font-weight:bold}
    .box{max-width:850px;margin:auto;background:#fff;padding:24px;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,0.08)}
    .head{display:flex;justify-content:space-between;border-bottom:2px solid #0f766e;padding-bottom:12px;margin-bottom:14px}
    table{width:100%;border-collapse:collapse;font-size:14px}
    th{background:#0f4c5c;color:#fff;padding:9px;text-align:left}
    td{border-bottom:1px solid #e2e8f0;padding:9px;vertical-align:top}
    .foot{text-align:center;margin-top:24px;padding-top:12px;border-top:1px dashed #cbd5e1;font-size:12px;color:#475569}
    @media print{.actions{display:none}body{background:#fff;padding:0}.box{box-shadow:none}}
  </style></head>
  <body>
    <div class="actions">
      <small>Insurance & Drug Inspector Ready Digital Invoice</small>
      <button class="btn" onclick="window.print()">🖨️ Print / Save PDF</button>
    </div>
    <div class="box">
      <div class="head">
        <div>
          ${inv.logo_url ? `<img src="${escapeHtml(inv.logo_url)}" style="height:48px;margin-bottom:4px;"/><br/>` : ''}
          <h2 style="margin:0;color:#0f4c5c;">${escapeHtml(inv.store_name)}</h2>
          <div style="font-size:13px;">${escapeHtml(inv.address)}, ${escapeHtml(inv.city_state_pin)}</div>
          <div style="font-size:13px;">Ph: ${escapeHtml(inv.phone)} | ${escapeHtml(inv.store_email)}</div>
          <div style="font-size:12px;"><strong>GSTIN:</strong> ${escapeHtml(inv.gstin)} | <strong>DL:</strong> ${escapeHtml(inv.drug_license_no)}</div>
        </div>
        <div style="text-align:right;font-size:13px;">
          <h3 style="margin:0;color:#0f766e;">TAX INVOICE</h3>
          <div><strong>No:</strong> ${escapeHtml(inv.invoice_no)}</div>
          <div><strong>Date:</strong> ${new Date(inv.created_at).toLocaleString('en-IN')}</div>
          <div><strong>Mode:</strong> ${escapeHtml(inv.payment_mode)} | <span style="color:#059669;">✔ Pharmacist Verified</span></div>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;background:#f8fafc;padding:10px;border-radius:6px;margin-bottom:14px;font-size:13px;">
        <div><strong>Patient:</strong> ${escapeHtml(inv.customer_name)} (${escapeHtml(inv.customer_age_gender)})<br/><strong>Mobile:</strong> ${escapeHtml(inv.customer_mobile)}</div>
        <div><strong>Doctor:</strong> ${escapeHtml(inv.doctor_name)}<br/><strong>Reg. No:</strong> ${escapeHtml(inv.doctor_reg_no)}</div>
      </div>
      <table><thead><tr><th>#</th><th>Medicine & Batch</th><th>Salt & Use</th><th>Qty</th><th>MRP</th><th>Total</th></tr></thead>
      <tbody>${rowsHtml}</tbody></table>
      <div style="text-align:right;font-size:19px;font-weight:bold;color:#0f4c5c;margin-top:14px;">
        Grand Total: ₹${Number(inv.total_amount).toFixed(2)}
      </div>
      ${paymentBoxHtml}
      <div class="foot">
        <strong>&copy; ${new Date().getFullYear()} Career Dekho Private Limited | Powered by Career Dekho Private Limited</strong>
      </div>
    </div>
  </body></html>`);
});
app.get('/api/inventory/:tenantId', async (req, res) => {
  const q = await pool.query(
    `SELECT ib.*, mm.brand_name, mm.manufacturer, mm.salt_composition, mm.therapeutic_use
     FROM inventory_batches ib JOIN medicines_master mm ON ib.medicine_id = mm.id
     WHERE ib.tenant_id = $1 ORDER BY ib.exp_date ASC`, [req.params.tenantId]
  );
  res.json(q.rows);
});
app.post('/api/returns', async (req, res) => {
  const { tenantId, invoiceNo, batchId, medicineName, returnedQty, refundAmount } = req.body;
  await pool.query(`UPDATE inventory_batches SET available_units = available_units + $1 WHERE id = $2`, [returnedQty, batchId]);
  await pool.query(
    `INSERT INTO credit_notes (tenant_id, invoice_no, batch_id, medicine_name, returned_qty, refund_amount)
     VALUES ($1,$2,$3,$4,$5,$6)`, [tenantId, invoiceNo, batchId, medicineName, returnedQty, refundAmount]
  );
  res.json({ success: true, message: 'Stock restored to original batch & Credit Note generated.' });
});
app.get('/api/udhaar/:tenantId', async (req, res) => {
  const q = await pool.query(`SELECT * FROM udhaar_ledger WHERE tenant_id = $1 ORDER BY created_at DESC`, [req.params.tenantId]);
  res.json(q.rows);
});
app.post('/api/udhaar/pay', async (req, res) => {
  const { tenantId, customerName, customerMobile, amount } = req.body;
  await pool.query(
    `INSERT INTO udhaar_ledger (tenant_id, customer_name, customer_mobile, entry_type, amount) VALUES ($1,$2,$3,'CREDIT',$4)`,
    [tenantId, customerName, customerMobile, amount]
  );
  res.json({ success: true });
});
app.get('/api/reports/:tenantId', async (req, res) => {
  const tId = req.params.tenantId;
  const expiry90 = await pool.query(
    `SELECT mm.brand_name, ib.batch_no, ib.exp_date, ib.available_units
     FROM inventory_batches ib JOIN medicines_master mm ON ib.medicine_id = mm.id
     WHERE ib.tenant_id = $1 AND ib.exp_date <= CURRENT_DATE + INTERVAL '90 days' AND ib.available_units > 0`, [tId]
  );
  const lowStock = await pool.query(
    `SELECT mm.brand_name, ib.available_units FROM inventory_batches ib JOIN medicines_master mm ON ib.medicine_id = mm.id
     WHERE ib.tenant_id = $1 AND ib.available_units <= 15`, [tId]
  );
  const gstr = await pool.query(
    `SELECT COUNT(*) as total_bills, COALESCE(SUM(taxable_amount),0) as taxable, COALESCE(SUM(gst_amount),0) as total_gst, COALESCE(SUM(total_amount),0) as gross_sales
     FROM invoices WHERE tenant_id = $1`, [tId]
  );
  const h1 = await pool.query(`SELECT * FROM schedule_h1_register WHERE tenant_id = $1 ORDER BY dispensed_at DESC`, [tId]);
  res.json({ expiry90: expiry90.rows, lowStock: lowStock.rows, gstrSummary: gstr.rows[0], scheduleH1: h1.rows });
});
function requireAdmin(req, res, next) {
  const secret = process.env.SUPER_ADMIN_SECRET || 'ChangeThisStrongSecret@2026';
  if (req.headers['x-admin-secret'] !== secret) {
    return res.status(401).json({ error: 'Unauthorized Super Admin' });
  }
  next();
}
app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  const stores = await pool.query(`SELECT * FROM tenants ORDER BY id DESC`);
  const licenses = await pool.query(`SELECT * FROM terminal_licenses ORDER BY id DESC`);
  const ai = await pool.query(`SELECT value FROM system_settings WHERE key='active_ai_provider'`);
  res.json({ stores: stores.rows, licenses: licenses.rows, activeAiProvider: ai.rows[0]?.value || 'gemini' });
});
app.post('/api/admin/create-store', requireAdmin, async (req, res) => {
  try {
    const { storeName, email, phone, seats } = req.body;
    if (!email) return res.status(400).json({ error: 'Shop owner email zaroori hai' });
    const totalSeats = Math.max(1, parseInt(seats || '1', 10));
    const storeCode = 'CD-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    const tRes = await pool.query(
      `INSERT INTO tenants (store_code, store_name, email, phone, setup_completed)
       VALUES ($1, $2, $3, $4, FALSE) RETURNING id`,
      [storeCode, storeName || '', email, phone || '']
    );
    const tenantId = tRes.rows[0].id;
    const generatedKeys = [];
    for (let i = 0; i < totalSeats; i++) {
      const key = 'CD-' + crypto.randomBytes(4).toString('hex').toUpperCase();
      const role = i === 0 ? 'FULL_ADMIN' : 'BILLING_ONLY';
      await pool.query(
        `INSERT INTO terminal_licenses (tenant_id, license_key, role) VALUES ($1, $2, $3)`,
        [tenantId, key, role]
      );
      generatedKeys.push({ key, role });
    }
    await sendEmail(
      email,
      'Your Smart Pharmacy ERP License Keys - Career Dekho Private Limited',
      `<h3>Welcome to Smart Pharmacy ERP!</h3>
       <p><strong>Store Code:</strong> ${escapeHtml(storeCode)}</p>
       <p><strong>Terminal License Keys:</strong><br/>
       ${generatedKeys.map(k => `${k.key} (${k.role})`).join('<br/>')}</p>
       <p>Note: Har key sirf 1 computer se permanently lock hogi.</p>
       <hr/><small>Powered by Career Dekho Private Limited</small>`
    );
    res.json({ success: true, storeCode, generatedKeys });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.post('/api/admin/reset-hardware', requireAdmin, async (req, res) => {
  await pool.query(`UPDATE terminal_licenses SET hardware_fingerprint = NULL WHERE id = $1`, [req.body.licenseId]);
  res.json({ success: true, message: 'Hardware lock reset! Naye PC par login ho sakta hai.' });
});
app.post('/api/admin/add-seat', requireAdmin, async (req, res) => {
  const { tenantId, role } = req.body;
  const key = 'CD-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await pool.query(`INSERT INTO terminal_licenses (tenant_id, license_key, role) VALUES ($1,$2,$3)`, [tenantId, key, role || 'BILLING_ONLY']);
  res.json({ success: true, licenseKey: key });
});
app.post('/api/admin/switch-ai', requireAdmin, async (req, res) => {
  await pool.query(
    `INSERT INTO system_settings (key, value) VALUES ('active_ai_provider', $1)
     ON CONFLICT (key) DO UPDATE SET value = $1`, [req.body.provider]
  );
  res.json({ success: true });
});
const PORT = process.env.PORT || 3000;
initDatabase().then(() => {
  server.listen(PORT, () => console.log(`Career Dekho ERP Live on Port ${PORT}`));
}).catch(err => {
  console.error('Database Init Failed:', err);
  process.exit(1);
});