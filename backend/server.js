try { require('dotenv').config(); } catch (e) {}
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// -------------------------------------------------------------------
// Supabase Client (Server-side ONLY using SUPABASE_SERVICE_ROLE_KEY)
// -------------------------------------------------------------------
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const RECORDINGS_BUCKET = process.env.SUPABASE_RECORDINGS_BUCKET || 'recordings';

let supabase = null;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('❌ [Startup Error] Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables!');
  console.error('   Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Render -> Environment.');
} else {
  supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  console.log(`✅ Supabase client initialized (${SUPABASE_URL}, bucket: "${RECORDINGS_BUCKET}")`);
}

function requireSupabase(res) {
  if (!supabase) {
    const msg = 'Server is missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.';
    console.error('❌ [Supabase Config Error]', msg);
    res.status(500).json({ success: false, error: msg });
    return false;
  }
  return true;
}

function sbCheck(opName, { data, error }) {
  if (error) {
    console.error(`❌ [Supabase Error] ${opName}:`, error.message || error, error.details || '', error.hint || '');
    const err = new Error(`${opName} failed: ${error.message || JSON.stringify(error)}`);
    err.status = 500;
    throw err;
  }
  return data;
}

// Memory-only multer upload (ZERO files written to Render's ephemeral disk)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }
});

// -------------------------------------------------------------------
// Row Mappers (Supabase snake_case <-> Frontend camelCase)
// -------------------------------------------------------------------
function mapLeadFromDB(row) {
  return {
    id: Number(row.id),
    refId: row.ref_id || '',
    company: row.company || '',
    name: row.name || 'Founder & Principal Designer',
    first: row.first || '',
    phone: row.phone || '',
    altPhone: row.alt_phone || '',
    city: row.city || '',
    address: row.address || '',
    website: row.website || '',
    gmaps: row.gmaps || '',
    instagram: row.instagram || '',
    email: row.email || '',
    rating: row.rating || '',
    reviews: row.reviews || '',
    specialty: row.specialty || '',
    tier: row.tier || '',
    audit: row.audit || '',
    hook: row.hook || '',
    details: Array.isArray(row.details) ? row.details : [],
    caller: row.assigned_desk || null,
    status: row.status || 'NC',
    notes: row.notes || '',
    recordingUrl: row.recording_url || '',
    recordingName: row.recording_name || '',
    followUp: row.follow_up ? Number(row.follow_up) : null,
    sentToAdmin: Boolean(row.sent_to_admin),
    convertedAt: row.converted_at ? Number(row.converted_at) : null,
    source: row.source || '',
    history: Array.isArray(row.history) ? row.history : [],
    updatedAt: row.updated_at || null
  };
}

function mapLeadToDB(l, includeId = false) {
  const lastHist = Array.isArray(l.history) && l.history.length > 0 ? l.history[l.history.length - 1] : null;
  const row = {
    ref_id: l.refId || '',
    company: l.company || '',
    name: l.name || 'Founder & Principal Designer',
    first: l.first || '',
    phone: String(l.phone || ''),
    alt_phone: l.altPhone || '',
    city: l.city || '',
    address: l.address || '',
    website: l.website || '',
    gmaps: l.gmaps || '',
    instagram: l.instagram || '',
    email: l.email || '',
    rating: l.rating ? String(l.rating) : '',
    reviews: l.reviews ? String(l.reviews) : '',
    specialty: l.specialty || '',
    tier: l.tier || '',
    audit: l.audit || '',
    hook: l.hook || '',
    details: Array.isArray(l.details) ? l.details : [],
    assigned_desk: l.caller || null,
    status: l.status || 'NC',
    notes: l.notes !== undefined ? l.notes : (lastHist ? (lastHist.remark || '') : ''),
    recording_url: l.recordingUrl !== undefined ? l.recordingUrl : (lastHist && lastHist.recording ? (lastHist.recording.serverUrl || lastHist.recording.url || '') : ''),
    recording_name: l.recordingName !== undefined ? l.recordingName : (lastHist && lastHist.recording ? (lastHist.recording.name || '') : ''),
    follow_up: l.followUp ? Number(l.followUp) : null,
    sent_to_admin: l.sentToAdmin !== undefined ? Boolean(l.sentToAdmin) : (Boolean(l.status && l.status !== 'NC')),
    converted_at: l.convertedAt ? Number(l.convertedAt) : null,
    source: l.source || '',
    history: Array.isArray(l.history) ? l.history : [],
    updated_at: new Date().toISOString()
  };
  if (includeId && l.id) row.id = Number(l.id);
  return row;
}

function mapRecordingFromDB(row) {
  return {
    id: row.id,
    caller: row.caller,
    leadId: row.lead_id ? Number(row.lead_id) : null,
    company: row.company || '',
    name: row.name || '',
    phone: row.phone || '',
    city: row.city || '',
    status: row.status || '',
    remark: row.remark || '',
    date: Number(row.created_at_ms || Date.now()),
    file: row.file_name || 'recording.mp3',
    size: Number(row.file_size || 0),
    url: row.recording_url,
    serverUrl: row.recording_url
  };
}

// -------------------------------------------------------------------
// Health Check
// -------------------------------------------------------------------
app.get('/api/health', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const leadsRes = await supabase.from('leads').select('id', { count: 'exact', head: true });
    sbCheck('health leads check', leadsRes);
    const { data: buckets, error: bucketErr } = await supabase.storage.listBuckets();
    if (bucketErr) throw bucketErr;
    const hasBucket = (buckets || []).some(b => b.name === RECORDINGS_BUCKET);
    res.json({
      success: true,
      supabaseConnected: true,
      leadsCount: leadsRes.count || 0,
      recordingsBucketReady: hasBucket
    });
  } catch (err) {
    console.error('❌ [Health Check Failed]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------------
// Upload Audio Recording Directly to Supabase Storage ("recordings")
// -------------------------------------------------------------------
app.post('/api/recordings/upload', upload.single('recording'), async (req, res) => {
  if (!requireSupabase(res)) return;
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No audio recording file uploaded' });
  }
  try {
    const safeName = (req.file.originalname || 'recording.mp3').replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `calls/${Date.now()}-${safeName}`;

    const uploadRes = await supabase.storage
      .from(RECORDINGS_BUCKET)
      .upload(storagePath, req.file.buffer, {
        contentType: req.file.mimetype || 'audio/mpeg',
        upsert: false
      });

    sbCheck('storage.upload(recordings)', uploadRes);

    const { data: pubData } = supabase.storage
      .from(RECORDINGS_BUCKET)
      .getPublicUrl(storagePath);

    const publicUrl = pubData && pubData.publicUrl ? pubData.publicUrl : '';
    if (!publicUrl) {
      throw new Error('Failed to generate public URL for uploaded recording.');
    }

    console.log(`✅ Uploaded recording to Supabase Storage: ${storagePath} (${req.file.size} bytes)`);
    res.json({
      success: true,
      url: publicUrl,
      storagePath,
      filename: req.file.originalname,
      size: req.file.size
    });
  } catch (err) {
    console.error('❌ [Upload Recording Error]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------------
// Full State Pull directly from Supabase (Single Source of Truth)
// -------------------------------------------------------------------
app.get('/api/sync/state', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    // Supabase returns max 1000 rows by default; fetch all leads in pages if needed
    let allLeads = [];
    let from = 0;
    const pageSize = 1000;
    while (true) {
      const pageRes = await supabase
        .from('leads')
        .select('*')
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1);
      const rows = sbCheck('select leads', pageRes) || [];
      allLeads = allLeads.concat(rows.map(mapLeadFromDB));
      if (rows.length < pageSize) break;
      from += pageSize;
    }

    const recRes = await supabase
      .from('recordings')
      .select('*')
      .order('created_at_ms', { ascending: false });
    const recordings = (sbCheck('select recordings', recRes) || []).map(mapRecordingFromDB);

    const shiftRes = await supabase.from('caller_shifts').select('*');
    const shiftRows = sbCheck('select caller_shifts', shiftRes) || [];
    const shifts = {
      A: { status: 'idle', activeSec: 0, breakSec: 0, currentShiftStart: null, lastResumeTime: null, lastBreakStart: null, history: [] },
      B: { status: 'idle', activeSec: 0, breakSec: 0, currentShiftStart: null, lastResumeTime: null, lastBreakStart: null, history: [] },
      C: { status: 'idle', activeSec: 0, breakSec: 0, currentShiftStart: null, lastResumeTime: null, lastBreakStart: null, history: [] }
    };
    shiftRows.forEach(r => {
      if (r.caller && r.data) shifts[r.caller] = { ...shifts[r.caller], ...r.data };
    });

    const skipRes = await supabase.from('skipped_leads').select('*');
    const skipRows = sbCheck('select skipped_leads', skipRes) || [];
    const skippedLeads = skipRows.map(r => Number(r.lead_id));
    const skippedLogs = skipRows.map(r => r.log_data).filter(Boolean);

    res.json({
      success: true,
      leads: allLeads,
      recordings,
      shifts,
      skippedLeads,
      skippedLogs,
      updatedAt: Date.now()
    });
  } catch (err) {
    console.error('❌ [GET /api/sync/state Error]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------------
// Log Single Call Outcome + Optional Recording (Atomic Supabase Write)
// -------------------------------------------------------------------
app.post('/api/sync/call', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const { caller, leadId, company, name, phone, city, website, status, remark, fu, recording, conv } = req.body;
    if (!leadId || !status) {
      return res.status(400).json({ success: false, error: 'Missing leadId or status' });
    }

    const existingRes = await supabase
      .from('leads')
      .select('*')
      .eq('id', Number(leadId))
      .maybeSingle();
    const existing = sbCheck('fetch lead for call', existingRes);

    const nowMs = Date.now();
    const recUrl = recording ? (recording.serverUrl || recording.url || '') : '';
    const recName = recording ? (recording.name || 'call-recording.mp3') : '';

    const event = {
      t: nowMs,
      by: caller,
      status,
      remark: (remark || '').trim()
    };
    if (fu) event.fu = fu;
    if (recording) {
      event.recording = {
        name: recName,
        size: recording.size || 0,
        serverUrl: recUrl,
        url: recUrl
      };
    }

    let updatedLead;
    if (existing) {
      const prevHist = Array.isArray(existing.history) ? existing.history : [];
      const newHist = [...prevHist, event];
      const updatePayload = {
        status,
        notes: (remark || '').trim() || existing.notes || '',
        follow_up: fu ? Number(fu) : null,
        sent_to_admin: true,
        history: newHist,
        updated_at: new Date().toISOString()
      };
      if (recUrl) {
        updatePayload.recording_url = recUrl;
        updatePayload.recording_name = recName;
      }
      if (status === 'INT' && conv) {
        updatePayload.converted_at = nowMs;
      }

      const updRes = await supabase
        .from('leads')
        .update(updatePayload)
        .eq('id', Number(leadId))
        .select('*')
        .single();
      updatedLead = mapLeadFromDB(sbCheck('update lead on call', updRes));
    } else {
      const insPayload = mapLeadToDB({
        id: Number(leadId),
        caller,
        company: company || 'Studio Client',
        name: name || 'Principal',
        phone: phone || '',
        city: city || '',
        website: website || '',
        status,
        notes: (remark || '').trim(),
        recordingUrl: recUrl,
        recordingName: recName,
        followUp: fu || null,
        sentToAdmin: true,
        convertedAt: (status === 'INT' && conv) ? nowMs : null,
        history: [event]
      }, true);
      const insRes = await supabase.from('leads').insert(insPayload).select('*').single();
      updatedLead = mapLeadFromDB(sbCheck('insert lead on call', insRes));
    }

    // Insert call_logs audit record
    const logRes = await supabase.from('call_logs').insert({
      lead_id: Number(updatedLead.id),
      caller_desk: caller || 'A',
      status,
      notes: (remark || '').trim(),
      recording_url: recUrl,
      recording_name: recName,
      recording_size: recording ? Number(recording.size || 0) : 0,
      follow_up: fu ? Number(fu) : null,
      sent_to_admin: true
    });
    sbCheck('insert call_logs', logRes);

    // Insert recordings metadata row if recording attached
    let savedRecording = null;
    if (recording && recUrl) {
      const recRow = {
        id: `rec-${nowMs}-${leadId}`,
        caller: caller || 'A',
        lead_id: Number(updatedLead.id),
        company: company || updatedLead.company || '',
        name: name || updatedLead.name || '',
        phone: phone || updatedLead.phone || '',
        city: city || updatedLead.city || '',
        status,
        remark: (remark || '').trim(),
        file_name: recName,
        storage_path: recording.storagePath || '',
        file_size: Number(recording.size || 0),
        recording_url: recUrl,
        created_at_ms: nowMs
      };
      const recIns = await supabase.from('recordings').insert(recRow).select('*').single();
      savedRecording = mapRecordingFromDB(sbCheck('insert recordings', recIns));
    }

    console.log(`✅ Call saved to Supabase: Lead #${updatedLead.id} (${status}) by Caller ${caller}`);
    res.json({
      success: true,
      lead: updatedLead,
      recording: savedRecording,
      updatedAt: nowMs
    });
  } catch (err) {
    console.error('❌ [POST /api/sync/call Error]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------------
// Admin: Insert New Leads into Supabase (Excel / CSV / Manual Entry)
// -------------------------------------------------------------------
app.post('/api/leads/bulk-insert', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const { leads: newLeads } = req.body;
    if (!Array.isArray(newLeads) || newLeads.length === 0) {
      return res.status(400).json({ success: false, error: 'No leads provided' });
    }

    const rows = newLeads.map(l => mapLeadToDB({
      ...l,
      status: l.status || 'NC',
      sentToAdmin: l.status && l.status !== 'NC'
    }, false));

    const insRes = await supabase.from('leads').insert(rows).select('*');
    const inserted = sbCheck('bulk insert leads', insRes).map(mapLeadFromDB);

    // If any manual or self-sourced entry already had a call status/recording, save call_logs & recordings too
    for (let i = 0; i < inserted.length; i++) {
      const orig = newLeads[i];
      const saved = inserted[i];
      const hasCall = saved.status && saved.status !== 'NC';
      const rec = orig.history && orig.history[0] && orig.history[0].recording ? orig.history[0].recording : null;
      const recUrl = (rec && (rec.serverUrl || rec.url)) || saved.recordingUrl || '';
      const recName = (rec && rec.name) || saved.recordingName || '';

      if (hasCall) {
        const logRes = await supabase.from('call_logs').insert({
          lead_id: saved.id,
          caller_desk: saved.caller || 'A',
          status: saved.status,
          notes: saved.notes || '',
          recording_url: recUrl,
          recording_name: recName,
          recording_size: rec ? Number(rec.size || 0) : 0,
          follow_up: saved.followUp ? Number(saved.followUp) : null,
          sent_to_admin: true
        });
        sbCheck('insert call_logs (bulk-insert)', logRes);
      }

      if (recUrl) {
        const recIns = await supabase.from('recordings').insert({
          id: `rec-${Date.now()}-${saved.id}`,
          caller: saved.caller || 'A',
          lead_id: saved.id,
          company: saved.company,
          name: saved.name,
          phone: saved.phone,
          city: saved.city,
          status: saved.status,
          remark: saved.notes || '',
          file_name: recName || 'call-recording.mp3',
          storage_path: (rec && rec.storagePath) || '',
          file_size: rec ? Number(rec.size || 0) : 0,
          recording_url: recUrl,
          created_at_ms: Date.now()
        });
        sbCheck('insert recordings (bulk-insert)', recIns);
      }
    }

    console.log(`✅ Inserted ${inserted.length} new lead(s) into Supabase.`);
    res.json({ success: true, leads: inserted, count: inserted.length });
  } catch (err) {
    console.error('❌ [POST /api/leads/bulk-insert Error]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------------
// Admin: Assign / Reassign Leads or Convert Lead in Supabase
// -------------------------------------------------------------------
app.post('/api/leads/assign', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const { assignments } = req.body; // [{ id, caller }]
    if (!Array.isArray(assignments) || assignments.length === 0) {
      return res.status(400).json({ success: false, error: 'Missing assignments array' });
    }
    for (const item of assignments) {
      const upd = await supabase
        .from('leads')
        .update({ assigned_desk: item.caller || null, updated_at: new Date().toISOString() })
        .eq('id', Number(item.id));
      sbCheck(`assign lead #${item.id}`, upd);
    }
    console.log(`✅ Updated assignment for ${assignments.length} leads in Supabase.`);
    res.json({ success: true, updated: assignments.length });
  } catch (err) {
    console.error('❌ [POST /api/leads/assign Error]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/leads/:id/convert', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const id = Number(req.params.id);
    const convertedAt = Date.now();
    const upd = await supabase
      .from('leads')
      .update({ converted_at: convertedAt, sent_to_admin: true, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    const lead = mapLeadFromDB(sbCheck(`convert lead #${id}`, upd));
    res.json({ success: true, lead });
  } catch (err) {
    console.error('❌ [POST /api/leads/:id/convert Error]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------------
// Sync Caller Shift Timer to Supabase
// -------------------------------------------------------------------
app.post('/api/sync/shift', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const { caller, shift } = req.body;
    if (!caller || !shift) {
      return res.status(400).json({ success: false, error: 'Missing caller or shift data' });
    }
    const upsertRes = await supabase
      .from('caller_shifts')
      .upsert({
        caller,
        data: shift,
        updated_at: new Date().toISOString()
      }, { onConflict: 'caller' });
    sbCheck('upsert caller_shifts', upsertRes);
    res.json({ success: true, updatedAt: Date.now() });
  } catch (err) {
    console.error('❌ [POST /api/sync/shift Error]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------------
// Sync Skipped Lead to Supabase
// -------------------------------------------------------------------
app.post('/api/sync/skip', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const { leadId, caller, reason, logData } = req.body;
    if (!leadId) {
      return res.status(400).json({ success: false, error: 'Missing leadId' });
    }
    const upsertRes = await supabase
      .from('skipped_leads')
      .upsert({
        lead_id: Number(leadId),
        caller: caller || null,
        reason: reason || '',
        logged_at: Date.now(),
        log_data: logData || {}
      }, { onConflict: 'lead_id' });
    sbCheck('upsert skipped_leads', upsertRes);
    res.json({ success: true });
  } catch (err) {
    console.error('❌ [POST /api/sync/skip Error]', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -------------------------------------------------------------------
// Serve Frontend Static Files (Never writes or seeds leads)
// -------------------------------------------------------------------
const publicPath = path.join(__dirname, 'public');
const hasPublic = fs.existsSync(publicPath) && fs.existsSync(path.join(publicPath, 'index.html'));
const rootIndex = path.join(__dirname, 'index.html');
const hasRootIndex = fs.existsSync(rootIndex);

if (hasPublic) {
  app.use(express.static(publicPath));
}
app.use(express.static(__dirname));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  if (hasPublic) return res.sendFile(path.join(publicPath, 'index.html'));
  if (hasRootIndex) return res.sendFile(rootIndex);
  res.status(404).send('index.html not found.');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Telecalling CRM Backend running on http://localhost:${PORT}`);
  console.log('🗄️  Persistence: 100% Supabase PostgreSQL + Supabase Storage (Zero local disk state)');
});
