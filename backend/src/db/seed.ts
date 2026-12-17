import { DbInstance } from './schema.ts';
import { hashPassword } from '../auth/crypto.ts';

function isoDaysOffset(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function isoHoursOffset(hours: number): string {
  const d = new Date(Date.now() + hours * 60 * 60 * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

export const DEMO_HOSPITAL_ACCOUNTS = [
  { email: 'ops@metrogeneral.org', orgName: 'Metro General Hospital', orgType: 'hospital', city: 'Boston' },
  { email: 'blood@stjudeblood.org', orgName: 'St. Jude Regional Blood Bank', orgType: 'blood_bank', city: 'Cambridge' },
  { email: 'supply@mercytrauma.org', orgName: 'Mercy Trauma & Surgical Center', orgType: 'hospital', city: 'Worcester' },
  { email: 'pharmacy@harborview.org', orgName: 'Harborview Oncology Institute', orgType: 'hospital', city: 'Quincy' },
  { email: 'ops@northsidechildrens.org', orgName: "Northside Children's Hospital", orgType: 'hospital', city: 'Lowell' },
  { email: 'dispatch@redcrossdepot.org', orgName: 'New England Central Blood Depository', orgType: 'blood_bank', city: 'Providence' },
];

export const SYNTHETIC_ORG_REGISTRATIONS = [
  'REG-MA-HOSP-1001',
  'REG-MA-BLD-2001',
  'REG-MA-HOSP-1002',
  'REG-MA-HOSP-1003',
  'REG-MA-HOSP-1004',
  'REG-RI-BLD-2002',
  'REG-MA-HOSP-1005',
  'REG-NH-HOSP-1006',
  'REG-MA-BLD-2003',
];

const STANDARD_RESOURCE_CATALOG = [
  {
    name: 'Packed Red Blood Cells (O-)',
    category: 'blood_product',
    unit: 'units',
    is_blood: 1,
    blood_group: 'O-',
    component: 'PRBC',
    storage_type: 'cold_chain_2_8',
    min_temp: 2.0,
    max_temp: 6.0,
    unit_cost: 245,
    shelf_life: 42,
  },
  {
    name: 'Packed Red Blood Cells (A+)',
    category: 'blood_product',
    unit: 'units',
    is_blood: 1,
    blood_group: 'A+',
    component: 'PRBC',
    storage_type: 'cold_chain_2_8',
    min_temp: 2.0,
    max_temp: 6.0,
    unit_cost: 215,
    shelf_life: 42,
  },
  {
    name: 'Fresh Frozen Plasma (AB)',
    category: 'blood_product',
    unit: 'units',
    is_blood: 1,
    blood_group: 'AB',
    component: 'FFP',
    storage_type: 'ultra_cold_minus20',
    min_temp: -30.0,
    max_temp: -18.0,
    unit_cost: 165,
    shelf_life: 365,
  },
  {
    name: 'Single-Donor Platelets (O+)',
    category: 'blood_product',
    unit: 'units',
    is_blood: 1,
    blood_group: 'O+',
    component: 'Platelets',
    storage_type: 'platelet_20_24',
    min_temp: 20.0,
    max_temp: 24.0,
    unit_cost: 520,
    shelf_life: 5,
  },
  {
    name: 'Norepinephrine Bitartrate 4mg/4mL',
    category: 'medicine',
    unit: 'vials',
    is_blood: 0,
    blood_group: null,
    component: null,
    storage_type: 'ambient_15_25',
    min_temp: 15.0,
    max_temp: 25.0,
    unit_cost: 18.5,
    shelf_life: 360,
  },
  {
    name: 'Insulin Glargine 100 IU/mL',
    category: 'medicine',
    unit: 'pens',
    is_blood: 0,
    blood_group: null,
    component: null,
    storage_type: 'cold_chain_2_8',
    min_temp: 2.0,
    max_temp: 8.0,
    unit_cost: 42.0,
    shelf_life: 180,
  },
  {
    name: 'Meropenem 1g IV Vial',
    category: 'medicine',
    unit: 'vials',
    is_blood: 0,
    blood_group: null,
    component: null,
    storage_type: 'ambient_15_25',
    min_temp: 15.0,
    max_temp: 25.0,
    unit_cost: 24.0,
    shelf_life: 240,
  },
  {
    name: 'Albumin Human 20% Solution',
    category: 'medicine',
    unit: 'bottles',
    is_blood: 0,
    blood_group: null,
    component: null,
    storage_type: 'cold_chain_2_8',
    min_temp: 2.0,
    max_temp: 8.0,
    unit_cost: 88.0,
    shelf_life: 180,
  },
];

/**
 * Initializes the official persistent database with reference catalog and logistics fleet
 * without seeding synthetic organizations or demonstration records.
 * Safely flags any legacy synthetic organizations already present in an existing database.
 */
export function initializeOfficialDatabase(db: DbInstance): void {
  const runInit = db.transaction(() => {
    const placeholders = SYNTHETIC_ORG_REGISTRATIONS.map(() => '?').join(', ');
    db.prepare(
      `UPDATE organizations SET is_synthetic = 1 WHERE registration_identifier IN (${placeholders}) AND is_synthetic = 0`
    ).run(...SYNTHETIC_ORG_REGISTRATIONS);

    const catCount = db.prepare('SELECT COUNT(*) as count FROM resource_catalog').get() as { count: number };
    if (catCount.count === 0) {
      const insertRes = db.prepare(`
        INSERT INTO resource_catalog (
          name, category, unit, is_blood_product, blood_group, component,
          storage_type, min_temp_c, max_temp_c, default_unit_cost, standard_shelf_life_days
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of STANDARD_RESOURCE_CATALOG) {
        insertRes.run(
          r.name,
          r.category,
          r.unit,
          r.is_blood,
          r.blood_group,
          r.component,
          r.storage_type,
          r.min_temp,
          r.max_temp,
          r.unit_cost,
          r.shelf_life
        );
      }
    }

    const vehCount = db.prepare('SELECT COUNT(*) as count FROM vehicles').get() as { count: number };
    if (vehCount.count === 0) {
      const insertVehicle = db.prepare(`
        INSERT INTO vehicles (
          vehicle_code, name, vehicle_type, supported_storage_types_json,
          min_temp_c, max_temp_c, capacity_units, current_lat, current_lng, status, is_synthetic
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', 0)
      `);
      insertVehicle.run('CRYO-VAN-01', 'CryoMed Sprinter 01', 'Refrigerated Medical Van', JSON.stringify(['cold_chain_2_8', 'ambient_15_25']), 2.0, 8.0, 250, 42.3685, -71.0865);
      insertVehicle.run('CRYO-VAN-02', 'BioSafe Cold Courier 02', 'Dual-Zone Cold-Chain Van', JSON.stringify(['cold_chain_2_8', 'ultra_cold_minus20', 'ambient_15_25']), -30.0, 25.0, 300, 42.3551, -71.0656);
      insertVehicle.run('PLT-AGIT-03', 'Apheresis Platelet Shuttle 03', 'Agitated 20-24C Platelet Carrier', JSON.stringify(['platelet_20_24', 'ambient_15_25']), 20.0, 24.0, 80, 42.3712, -71.101);
      insertVehicle.run('ULTRA-FRZ-04', 'SubZero Plasma Transport 04', 'Ultra-Cold Freezer Van', JSON.stringify(['ultra_cold_minus20', 'cold_chain_2_8']), -30.0, 8.0, 180, 41.832, -71.415);
      insertVehicle.run('AMB-MED-05', 'Regional Pharmacy Express 05', 'Climate-Controlled Ambient Van', JSON.stringify(['ambient_15_25']), 15.0, 25.0, 500, 42.275, -71.755);
      insertVehicle.run('CRYO-VAN-06', 'Metro Emergency Blood Unit 06', 'Rapid Response Blood Van', JSON.stringify(['cold_chain_2_8', 'platelet_20_24']), 2.0, 24.0, 120, 42.255, -71.005);
    }
  });
  runInit();
}

export function seedDemoDatabase(db: DbInstance, force = false): void {
  seedDatabase(db, force);
}

export function seedDatabase(db: DbInstance, force = false): void {
  const existing = db.prepare('SELECT COUNT(*) as count FROM organizations').get() as { count: number };
  if (existing.count > 0 && !force) {
    return;
  }

  const runSeed = db.transaction(() => {
    if (force) {
      db.exec(`
        DELETE FROM digital_twin_events;
        DELETE FROM audit_logs;
        DELETE FROM notifications;
        DELETE FROM temperature_readings;
        DELETE FROM shipment_events;
        DELETE FROM shipments;
        DELETE FROM vehicles;
        DELETE FROM stock_reservations;
        DELETE FROM transfer_approvals;
        DELETE FROM transfers;
        DELETE FROM procurement_comparisons;
        DELETE FROM matching_recommendations;
        DELETE FROM surplus_declarations;
        DELETE FROM resource_requests;
        DELETE FROM forecast_results;
        DELETE FROM forecasting_consents;
        DELETE FROM historical_consumption;
        DELETE FROM inventory_history;
        DELETE FROM inventory_batches;
        DELETE FROM resource_catalog;
        DELETE FROM users;
        DELETE FROM organizations;
      `);
    }

    const demoPasswordHash = hashPassword('DemoHospital#2026');

    // 1. Organizations (9 verified synthetic hospitals & blood banks)
    const orgSeed = [
      {
        name: 'Metro General Hospital',
        org_type: 'hospital',
        reg: 'REG-MA-HOSP-1001',
        city: 'Boston',
        state: 'MA',
        address: '55 Fruit St, Boston, MA 02114',
        lat: 42.3626,
        lng: -71.0686,
        contact: 'Dr. Elena Rostova',
        phone: '+1-617-555-0101',
        email: 'ops@metrogeneral.org',
        sharing_level: 'network_shared',
        share_surplus: 1,
        share_requests: 1,
        consented: 1,
        historyDays: 35,
        userName: 'Elena Rostova, PharmD',
        role: 'Director of Clinical Supply',
      },
      {
        name: 'St. Jude Regional Blood Bank',
        org_type: 'blood_bank',
        reg: 'REG-MA-BLD-2001',
        city: 'Cambridge',
        state: 'MA',
        address: '1493 Cambridge St, Cambridge, MA 02139',
        lat: 42.3744,
        lng: -71.1045,
        contact: 'Marcus Vance',
        phone: '+1-617-555-0102',
        email: 'blood@stjudeblood.org',
        sharing_level: 'network_shared',
        share_surplus: 1,
        share_requests: 1,
        consented: 1,
        historyDays: 35,
        userName: 'Marcus Vance, MT(ASCP)',
        role: 'Blood Component Inventory Lead',
      },
      {
        name: 'Mercy Trauma & Surgical Center',
        org_type: 'hospital',
        reg: 'REG-MA-HOSP-1002',
        city: 'Worcester',
        state: 'MA',
        address: '55 Lake Ave N, Worcester, MA 01655',
        lat: 42.2775,
        lng: -71.7615,
        contact: 'Dr. Priya Nair',
        phone: '+1-508-555-0103',
        email: 'supply@mercytrauma.org',
        sharing_level: 'matching_only',
        share_surplus: 1,
        share_requests: 1,
        consented: 0, // No forecasting consent (demonstrates consent gating)
        historyDays: 30,
        userName: 'Dr. Priya Nair',
        role: 'Trauma Pharmacy Coordinator',
      },
      {
        name: 'Harborview Oncology Institute',
        org_type: 'hospital',
        reg: 'REG-MA-HOSP-1003',
        city: 'Quincy',
        state: 'MA',
        address: '114 Whitwell St, Quincy, MA 02169',
        lat: 42.2529,
        lng: -71.0023,
        contact: 'David Chen',
        phone: '+1-617-555-0104',
        email: 'pharmacy@harborview.org',
        sharing_level: 'network_shared',
        share_surplus: 1,
        share_requests: 1,
        consented: 1,
        historyDays: 35,
        userName: 'David Chen, RPh',
        role: 'Oncology Formulary Lead',
      },
      {
        name: "Northside Children's Hospital",
        org_type: 'hospital',
        reg: 'REG-MA-HOSP-1004',
        city: 'Lowell',
        state: 'MA',
        address: '295 Varnum Ave, Lowell, MA 01854',
        lat: 42.6429,
        lng: -71.3358,
        contact: 'Sarah Jenkins',
        phone: '+1-978-555-0105',
        email: 'ops@northsidechildrens.org',
        sharing_level: 'matching_only',
        share_surplus: 1,
        share_requests: 1,
        consented: 1,
        historyDays: 8, // Insufficient data (< 14 days) to test data sufficiency check
        userName: 'Sarah Jenkins',
        role: 'Pediatric Supply Specialist',
      },
      {
        name: 'New England Central Blood Depository',
        org_type: 'blood_bank',
        reg: 'REG-RI-BLD-2002',
        city: 'Providence',
        state: 'RI',
        address: '405 Promenade St, Providence, RI 02908',
        lat: 41.8295,
        lng: -71.4199,
        contact: 'Dr. Omar Al-Mansoor',
        phone: '+1-401-555-0106',
        email: 'dispatch@redcrossdepot.org',
        sharing_level: 'network_shared',
        share_surplus: 1,
        share_requests: 1,
        consented: 1,
        historyDays: 35,
        userName: 'Dr. Omar Al-Mansoor',
        role: 'Regional Blood Distribution Chief',
      },
      {
        name: 'Valley Community Hospital',
        org_type: 'hospital',
        reg: 'REG-MA-HOSP-1005',
        city: 'Springfield',
        state: 'MA',
        address: '759 Chestnut St, Springfield, MA 01199',
        lat: 42.1195,
        lng: -72.6032,
        contact: 'Hannah Brooks',
        phone: '+1-413-555-0107',
        email: 'inventory@valleycommunity.org',
        sharing_level: 'private',
        share_surplus: 0,
        share_requests: 0,
        consented: 0,
        historyDays: 0,
        userName: 'Hannah Brooks',
        role: 'Materials Manager',
      },
      {
        name: 'Eastgate Memorial Medical Center',
        org_type: 'hospital',
        reg: 'REG-NH-HOSP-1006',
        city: 'Nashua',
        state: 'NH',
        address: '17 Prospect St, Nashua, NH 03060',
        lat: 42.7556,
        lng: -71.4648,
        contact: 'Lucas Meyer',
        phone: '+1-603-555-0108',
        email: 'supply@eastgatememorial.org',
        sharing_level: 'network_shared',
        share_surplus: 1,
        share_requests: 1,
        consented: 1,
        historyDays: 30,
        userName: 'Lucas Meyer',
        role: 'Pharmacy Operations Manager',
      },
      {
        name: 'Baystate Blood & Apheresis Center',
        org_type: 'blood_bank',
        reg: 'REG-MA-BLD-2003',
        city: 'Brockton',
        state: 'MA',
        address: '680 Centre St, Brockton, MA 02302',
        lat: 42.0815,
        lng: -70.9964,
        contact: 'Nadia Patel',
        phone: '+1-508-555-0109',
        email: 'lab@baystateblood.org',
        sharing_level: 'network_shared',
        share_surplus: 1,
        share_requests: 1,
        consented: 0,
        historyDays: 20,
        userName: 'Nadia Patel',
        role: 'Apheresis Lab Director',
      },
    ];

    const insertOrg = db.prepare(`
      INSERT INTO organizations (
        name, org_type, registration_identifier, city, state, address, latitude, longitude,
        contact_person, contact_phone, contact_email, verification_status, sharing_level,
        share_surplus_publicly, share_requests_publicly, is_synthetic, last_inventory_sync_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, 1, ?)
    `);

    const insertUser = db.prepare(`
      INSERT INTO users (organization_id, email, password_hash, full_name, role_title)
      VALUES (?, ?, ?, ?, ?)
    `);

    const insertConsent = db.prepare(`
      INSERT INTO forecasting_consents (organization_id, consented, consented_at, min_history_days_required, notes)
      VALUES (?, ?, ?, 14, ?)
    `);

    const orgIds: Record<string, number> = {};
    const userIds: Record<string, number> = {};

    orgSeed.forEach((o, idx) => {
      const syncTime = idx === 6 ? isoHoursOffset(-96) : isoHoursOffset(-1 * (idx + 1));
      const orgRes = insertOrg.run(
        o.name,
        o.org_type,
        o.reg,
        o.city,
        o.state,
        o.address,
        o.lat,
        o.lng,
        o.contact,
        o.phone,
        o.email,
        o.sharing_level,
        o.share_surplus,
        o.share_requests,
        syncTime
      );
      const orgId = Number(orgRes.lastInsertRowid);
      orgIds[o.email] = orgId;

      const userRes = insertUser.run(orgId, o.email, demoPasswordHash, o.userName, o.role);
      userIds[o.email] = Number(userRes.lastInsertRowid);

      insertConsent.run(
        orgId,
        o.consented,
        o.consented ? isoHoursOffset(-240) : null,
        o.consented
          ? 'Hospital consented to local historical demand forecasting.'
          : 'Forecasting disabled until explicit consent is granted.'
      );
    });

    // 2. Resource Catalog (4 Blood Products + 4 Critical Medicines)
    const resources = [
      {
        name: 'Packed Red Blood Cells (O-)',
        category: 'blood_product',
        unit: 'units',
        is_blood: 1,
        blood_group: 'O-',
        component: 'PRBC',
        storage_type: 'cold_chain_2_8',
        min_temp: 2.0,
        max_temp: 6.0,
        unit_cost: 245,
        shelf_life: 42,
      },
      {
        name: 'Packed Red Blood Cells (A+)',
        category: 'blood_product',
        unit: 'units',
        is_blood: 1,
        blood_group: 'A+',
        component: 'PRBC',
        storage_type: 'cold_chain_2_8',
        min_temp: 2.0,
        max_temp: 6.0,
        unit_cost: 215,
        shelf_life: 42,
      },
      {
        name: 'Fresh Frozen Plasma (AB)',
        category: 'blood_product',
        unit: 'units',
        is_blood: 1,
        blood_group: 'AB',
        component: 'FFP',
        storage_type: 'ultra_cold_minus20',
        min_temp: -30.0,
        max_temp: -18.0,
        unit_cost: 165,
        shelf_life: 365,
      },
      {
        name: 'Single-Donor Platelets (O+)',
        category: 'blood_product',
        unit: 'units',
        is_blood: 1,
        blood_group: 'O+',
        component: 'Platelets',
        storage_type: 'platelet_20_24',
        min_temp: 20.0,
        max_temp: 24.0,
        unit_cost: 520,
        shelf_life: 5,
      },
      {
        name: 'Norepinephrine Bitartrate 4mg/4mL',
        category: 'medicine',
        unit: 'vials',
        is_blood: 0,
        blood_group: null,
        component: null,
        storage_type: 'ambient_15_25',
        min_temp: 15.0,
        max_temp: 25.0,
        unit_cost: 18.5,
        shelf_life: 360,
      },
      {
        name: 'Insulin Glargine 100 IU/mL',
        category: 'medicine',
        unit: 'pens',
        is_blood: 0,
        blood_group: null,
        component: null,
        storage_type: 'cold_chain_2_8',
        min_temp: 2.0,
        max_temp: 8.0,
        unit_cost: 42.0,
        shelf_life: 180,
      },
      {
        name: 'Meropenem 1g IV Vial',
        category: 'medicine',
        unit: 'vials',
        is_blood: 0,
        blood_group: null,
        component: null,
        storage_type: 'ambient_15_25',
        min_temp: 15.0,
        max_temp: 25.0,
        unit_cost: 24.0,
        shelf_life: 240,
      },
      {
        name: 'Albumin Human 20% Solution',
        category: 'medicine',
        unit: 'bottles',
        is_blood: 0,
        blood_group: null,
        component: null,
        storage_type: 'cold_chain_2_8',
        min_temp: 2.0,
        max_temp: 8.0,
        unit_cost: 88.0,
        shelf_life: 180,
      },
    ];

    const insertRes = db.prepare(`
      INSERT INTO resource_catalog (
        name, category, unit, is_blood_product, blood_group, component,
        storage_type, min_temp_c, max_temp_c, default_unit_cost, standard_shelf_life_days
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const resIds: Record<string, number> = {};
    for (const r of resources) {
      const info = insertRes.run(
        r.name,
        r.category,
        r.unit,
        r.is_blood,
        r.blood_group,
        r.component,
        r.storage_type,
        r.min_temp,
        r.max_temp,
        r.unit_cost,
        r.shelf_life
      );
      resIds[r.name] = Number(info.lastInsertRowid);
    }

    // 3. Inventory Batches & History & Surplus Declarations
    const insertBatch = db.prepare(`
      INSERT INTO inventory_batches (
        organization_id, resource_id, batch_number, total_quantity, reserved_quantity,
        available_quantity, safety_stock, transferable_quantity, manufacturing_date, expiry_date,
        storage_requirement, unit_cost, is_outdated, last_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertHist = db.prepare(`
      INSERT INTO inventory_history (
        batch_id, organization_id, action_type, delta_total, delta_reserved, delta_transferable, note, actor_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertSurplus = db.prepare(`
      INSERT INTO surplus_declarations (
        organization_id, batch_id, resource_id, declared_quantity, min_remaining_shelf_life_days, note, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, 1)
    `);

    type BatchSeed = {
      orgEmail: string;
      resName: string;
      batch: string;
      total: number;
      reserved: number;
      safety: number;
      transferable: number;
      mfgOffset: number;
      expOffset: number;
      outdated?: boolean;
      hoursAgo?: number;
      declareSurplus?: boolean;
      surplusNote?: string;
    };

    const batches: BatchSeed[] = [
      // Metro General Hospital (Boston) - short on O- PRBC and Meropenem, surplus on Insulin Glargine & Albumin
      {
        orgEmail: 'ops@metrogeneral.org',
        resName: 'Packed Red Blood Cells (O-)',
        batch: 'PRBC-O-2601',
        total: 12,
        reserved: 0,
        safety: 18,
        transferable: 0,
        mfgOffset: -14,
        expOffset: 24,
      },
      {
        orgEmail: 'ops@metrogeneral.org',
        resName: 'Norepinephrine Bitartrate 4mg/4mL',
        batch: 'NOREPI-881A',
        total: 95,
        reserved: 0,
        safety: 40,
        transferable: 25,
        mfgOffset: -60,
        expOffset: 85,
        declareSurplus: true,
        surplusNote: 'Confirmed ward overstock after seasonal shift',
      },
      {
        orgEmail: 'ops@metrogeneral.org',
        resName: 'Insulin Glargine 100 IU/mL',
        batch: 'INSG-4402',
        total: 140,
        reserved: 0,
        safety: 45,
        transferable: 60,
        mfgOffset: -45,
        expOffset: 22,
        declareSurplus: true,
        surplusNote: 'Cold-chain verified surplus ready for regional redistribution',
      },
      {
        orgEmail: 'ops@metrogeneral.org',
        resName: 'Meropenem 1g IV Vial',
        batch: 'MERO-1102',
        total: 18,
        reserved: 0,
        safety: 35,
        transferable: 0,
        mfgOffset: -90,
        expOffset: 110,
      },
      {
        orgEmail: 'ops@metrogeneral.org',
        resName: 'Albumin Human 20% Solution',
        batch: 'ALBM-304C',
        total: 52,
        reserved: 0,
        safety: 20,
        transferable: 16,
        mfgOffset: -120,
        expOffset: 5, // Near expiry alert!
        declareSurplus: true,
        surplusNote: 'Near-expiry batch (5 days remaining) — requires rapid consumption',
      },

      // St. Jude Regional Blood Bank (Cambridge) - strong surplus of O- PRBC, A+ PRBC, FFP, Platelets
      {
        orgEmail: 'blood@stjudeblood.org',
        resName: 'Packed Red Blood Cells (O-)',
        batch: 'SJ-PRBC-O-904',
        total: 68,
        reserved: 8,
        safety: 20,
        transferable: 35,
        mfgOffset: -10,
        expOffset: 30,
        declareSurplus: true,
        surplusNote: 'Verified O-negative regional reserve available for trauma support',
      },
      {
        orgEmail: 'blood@stjudeblood.org',
        resName: 'Packed Red Blood Cells (A+)',
        batch: 'SJ-PRBC-A-912',
        total: 84,
        reserved: 0,
        safety: 25,
        transferable: 40,
        mfgOffset: -12,
        expOffset: 28,
        declareSurplus: true,
        surplusNote: 'A+ packed red cell surplus',
      },
      {
        orgEmail: 'blood@stjudeblood.org',
        resName: 'Fresh Frozen Plasma (AB)',
        batch: 'SJ-FFP-AB-311',
        total: 55,
        reserved: 0,
        safety: 15,
        transferable: 25,
        mfgOffset: -40,
        expOffset: 210,
        declareSurplus: true,
        surplusNote: 'Ultra-cold AB plasma surplus',
      },
      {
        orgEmail: 'blood@stjudeblood.org',
        resName: 'Single-Donor Platelets (O+)',
        batch: 'SJ-PLT-O-108',
        total: 18,
        reserved: 0,
        safety: 6,
        transferable: 8,
        mfgOffset: -1,
        expOffset: 4,
        declareSurplus: true,
        surplusNote: '20-24C agitated platelets — urgent shelf life',
      },

      // Mercy Trauma & Surgical Center (Worcester) - short on O- PRBC and Norepinephrine
      {
        orgEmail: 'supply@mercytrauma.org',
        resName: 'Packed Red Blood Cells (O-)',
        batch: 'MT-PRBC-O-501',
        total: 9,
        reserved: 0,
        safety: 16,
        transferable: 0,
        mfgOffset: -18,
        expOffset: 20,
      },
      {
        orgEmail: 'supply@mercytrauma.org',
        resName: 'Norepinephrine Bitartrate 4mg/4mL',
        batch: 'MT-NOREPI-221',
        total: 22,
        reserved: 0,
        safety: 35,
        transferable: 0,
        mfgOffset: -80,
        expOffset: 95,
      },
      {
        orgEmail: 'supply@mercytrauma.org',
        resName: 'Meropenem 1g IV Vial',
        batch: 'MT-MERO-773',
        total: 160,
        reserved: 0,
        safety: 40,
        transferable: 90,
        mfgOffset: -45,
        expOffset: 150,
        declareSurplus: true,
        surplusNote: 'Regional antibiotic surplus',
      },

      // Harborview Oncology Institute (Quincy) - surplus of Meropenem & Albumin, needs Platelets
      {
        orgEmail: 'pharmacy@harborview.org',
        resName: 'Meropenem 1g IV Vial',
        batch: 'HV-MERO-319',
        total: 130,
        reserved: 0,
        safety: 30,
        transferable: 75,
        mfgOffset: -30,
        expOffset: 165,
        declareSurplus: true,
        surplusNote: 'Oncology formulary overstock available for transfer',
      },
      {
        orgEmail: 'pharmacy@harborview.org',
        resName: 'Albumin Human 20% Solution',
        batch: 'HV-ALBM-118',
        total: 74,
        reserved: 0,
        safety: 20,
        transferable: 40,
        mfgOffset: -25,
        expOffset: 120,
        declareSurplus: true,
        surplusNote: 'Cold-chain verified Albumin 20%',
      },
      {
        orgEmail: 'pharmacy@harborview.org',
        resName: 'Single-Donor Platelets (O+)',
        batch: 'HV-PLT-O-044',
        total: 4,
        reserved: 0,
        safety: 10,
        transferable: 0,
        mfgOffset: -2,
        expOffset: 3,
      },

      // Northside Children's Hospital (Lowell)
      {
        orgEmail: 'ops@northsidechildrens.org',
        resName: 'Insulin Glargine 100 IU/mL',
        batch: 'NC-INSG-602',
        total: 24,
        reserved: 0,
        safety: 30,
        transferable: 0,
        mfgOffset: -50,
        expOffset: 90,
      },
      {
        orgEmail: 'ops@northsidechildrens.org',
        resName: 'Norepinephrine Bitartrate 4mg/4mL',
        batch: 'NC-NOREPI-309',
        total: 110,
        reserved: 0,
        safety: 30,
        transferable: 55,
        mfgOffset: -30,
        expOffset: 140,
        declareSurplus: true,
        surplusNote: 'Surplus ampoules ready for ICU dispatch',
      },

      // New England Central Blood Depository (Providence)
      {
        orgEmail: 'dispatch@redcrossdepot.org',
        resName: 'Packed Red Blood Cells (O-)',
        batch: 'NE-PRBC-O-811',
        total: 92,
        reserved: 0,
        safety: 25,
        transferable: 55,
        mfgOffset: -7,
        expOffset: 34,
        declareSurplus: true,
        surplusNote: 'Primary O-negative regional buffer',
      },
      {
        orgEmail: 'dispatch@redcrossdepot.org',
        resName: 'Fresh Frozen Plasma (AB)',
        batch: 'NE-FFP-AB-402',
        total: 70,
        reserved: 0,
        safety: 20,
        transferable: 40,
        mfgOffset: -20,
        expOffset: 240,
        declareSurplus: true,
        surplusNote: 'AB FFP reserve available for trauma transfers',
      },

      // Valley Community Hospital (Springfield) - private sharing level, outdated batch example
      {
        orgEmail: 'inventory@valleycommunity.org',
        resName: 'Meropenem 1g IV Vial',
        batch: 'VC-MERO-099',
        total: 65,
        reserved: 0,
        safety: 25,
        transferable: 20,
        mfgOffset: -100,
        expOffset: 90,
        outdated: true,
        hoursAgo: 100,
      },

      // Eastgate Memorial Medical Center (Nashua)
      {
        orgEmail: 'supply@eastgatememorial.org',
        resName: 'Insulin Glargine 100 IU/mL',
        batch: 'EG-INSG-701',
        total: 120,
        reserved: 0,
        safety: 35,
        transferable: 60,
        mfgOffset: -20,
        expOffset: 130,
        declareSurplus: true,
        surplusNote: 'Refrigerated Insulin Glargine surplus',
      },
      {
        orgEmail: 'supply@eastgatememorial.org',
        resName: 'Meropenem 1g IV Vial',
        batch: 'EG-MERO-208',
        total: 88,
        reserved: 0,
        safety: 25,
        transferable: 45,
        mfgOffset: -35,
        expOffset: 110,
        declareSurplus: true,
        surplusNote: 'Meropenem vials cleared for redistribution',
      },

      // Baystate Blood & Apheresis Center (Brockton)
      {
        orgEmail: 'lab@baystateblood.org',
        resName: 'Packed Red Blood Cells (O-)',
        batch: 'BS-PRBC-O-212',
        total: 42,
        reserved: 0,
        safety: 15,
        transferable: 20,
        mfgOffset: -33,
        expOffset: 6, // Near-expiry blood batch!
        declareSurplus: true,
        surplusNote: '6-day remaining shelf life — match only with high-throughput receivers',
      },
    ];

    const batchIds: Record<string, number> = {};
    for (const b of batches) {
      const orgId = orgIds[b.orgEmail];
      const resId = resIds[b.resName];
      const resMeta = resources.find((r) => r.name === b.resName)!;
      const available = b.total - b.reserved;
      const updatedAt = isoHoursOffset(-(b.hoursAgo ?? 2));
      const info = insertBatch.run(
        orgId,
        resId,
        b.batch,
        b.total,
        b.reserved,
        available,
        b.safety,
        b.transferable,
        isoDaysOffset(b.mfgOffset),
        isoDaysOffset(b.expOffset),
        resMeta.storage_type,
        resMeta.unit_cost,
        b.outdated ? 1 : 0,
        updatedAt
      );
      const batchId = Number(info.lastInsertRowid);
      batchIds[b.batch] = batchId;

      insertHist.run(
        batchId,
        orgId,
        'initial_seed',
        b.total,
        b.reserved,
        b.transferable,
        'Synthetic baseline batch seeded for demonstration.',
        userIds[b.orgEmail]
      );

      if (b.declareSurplus && b.transferable > 0) {
        insertSurplus.run(orgId, batchId, resId, b.transferable, 5, b.surplusNote || '');
      }
    }

    // 4. Historical Consumption (35 days of realistic synthetic hospital usage for consented & non-consented orgs)
    const insertConsumption = db.prepare(`
      INSERT INTO historical_consumption (organization_id, resource_id, usage_date, quantity_used, is_synthetic, source_label)
      VALUES (?, ?, ?, ?, 1, 'synthetic_baseline')
    `);

    const consumptionProfiles: Array<{ orgEmail: string; resName: string; base: number; amp: number; days: number }> = [
      { orgEmail: 'ops@metrogeneral.org', resName: 'Packed Red Blood Cells (O-)', base: 6.2, amp: 2.1, days: 35 },
      { orgEmail: 'ops@metrogeneral.org', resName: 'Meropenem 1g IV Vial', base: 14.5, amp: 3.4, days: 35 },
      { orgEmail: 'ops@metrogeneral.org', resName: 'Insulin Glargine 100 IU/mL', base: 9.0, amp: 1.8, days: 35 },
      { orgEmail: 'ops@metrogeneral.org', resName: 'Norepinephrine Bitartrate 4mg/4mL', base: 7.4, amp: 2.0, days: 35 },
      { orgEmail: 'blood@stjudeblood.org', resName: 'Packed Red Blood Cells (O-)', base: 11.2, amp: 3.0, days: 35 },
      { orgEmail: 'blood@stjudeblood.org', resName: 'Single-Donor Platelets (O+)', base: 4.5, amp: 1.4, days: 35 },
      { orgEmail: 'supply@mercytrauma.org', resName: 'Packed Red Blood Cells (O-)', base: 5.8, amp: 2.2, days: 30 },
      { orgEmail: 'pharmacy@harborview.org', resName: 'Single-Donor Platelets (O+)', base: 3.8, amp: 1.2, days: 35 },
      { orgEmail: 'pharmacy@harborview.org', resName: 'Meropenem 1g IV Vial', base: 8.2, amp: 1.9, days: 35 },
      { orgEmail: 'ops@northsidechildrens.org', resName: 'Insulin Glargine 100 IU/mL', base: 5.4, amp: 1.1, days: 8 },
      { orgEmail: 'dispatch@redcrossdepot.org', resName: 'Packed Red Blood Cells (O-)', base: 14.0, amp: 3.5, days: 35 },
      { orgEmail: 'supply@eastgatememorial.org', resName: 'Meropenem 1g IV Vial', base: 6.4, amp: 1.5, days: 30 },
    ];

    for (const prof of consumptionProfiles) {
      const orgId = orgIds[prof.orgEmail];
      const resId = resIds[prof.resName];
      for (let d = prof.days; d >= 1; d--) {
        const dayStr = isoDaysOffset(-d);
        const dayOfWeek = new Date(dayStr).getDay();
        const weekdayFactor = dayOfWeek === 0 || dayOfWeek === 6 ? 0.85 : 1.08;
        const trendFactor = 1 + ((prof.days - d) / prof.days) * 0.14;
        const wave = Math.sin(d * 0.65) * prof.amp;
        const val = Math.max(1, Math.round((prof.base * weekdayFactor * trendFactor + wave) * 10) / 10);
        insertConsumption.run(orgId, resId, dayStr, val);
      }
    }

    // 5. Resource Requests
    const insertReq = db.prepare(`
      INSERT INTO resource_requests (
        organization_id, resource_id, required_quantity, fulfilled_quantity, urgency,
        required_deadline, min_remaining_shelf_life_days, storage_requirement,
        additional_instructions, expected_daily_consumption, status, share_with_network
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const req1 = Number(
      insertReq.run(
        orgIds['ops@metrogeneral.org'],
        resIds['Packed Red Blood Cells (O-)'],
        24,
        0,
        'critical',
        isoHoursOffset(18),
        14,
        'cold_chain_2_8',
        'Emergency trauma & surgical blood bank replenishment. Must maintain continuous 2-6C chain.',
        6.5,
        'Pending',
        1
      ).lastInsertRowid
    );

    const req2 = Number(
      insertReq.run(
        orgIds['ops@metrogeneral.org'],
        resIds['Meropenem 1g IV Vial'],
        50,
        0,
        'high',
        isoHoursOffset(48),
        45,
        'ambient_15_25',
        'ICU sepsis protocol replenishment.',
        14.0,
        'Pending',
        1
      ).lastInsertRowid
    );

    const req3 = Number(
      insertReq.run(
        orgIds['supply@mercytrauma.org'],
        resIds['Norepinephrine Bitartrate 4mg/4mL'],
        40,
        0,
        'high',
        isoHoursOffset(36),
        30,
        'ambient_15_25',
        'Trauma ICU vasopressor replenishment.',
        8.0,
        'Matching',
        1
      ).lastInsertRowid
    );

    const req4 = Number(
      insertReq.run(
        orgIds['pharmacy@harborview.org'],
        resIds['Single-Donor Platelets (O+)'],
        10,
        8,
        'critical',
        isoHoursOffset(12),
        2,
        'platelet_20_24',
        'Bone marrow transplant platelet support.',
        4.0,
        'Partially Fulfilled',
        1
      ).lastInsertRowid
    );

    const req5 = Number(
      insertReq.run(
        orgIds['ops@northsidechildrens.org'],
        resIds['Insulin Glargine 100 IU/mL'],
        30,
        0,
        'medium',
        isoHoursOffset(72),
        20,
        'cold_chain_2_8',
        'Pediatric endocrinology ward stock.',
        5.0,
        'Pending',
        1
      ).lastInsertRowid
    );

    // 6. Synthetic Vehicles
    const insertVehicle = db.prepare(`
      INSERT INTO vehicles (
        vehicle_code, name, vehicle_type, supported_storage_types_json,
        min_temp_c, max_temp_c, capacity_units, current_lat, current_lng, status, is_synthetic
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);

    const v1 = Number(
      insertVehicle.run(
        'CRYO-VAN-01',
        'CryoMed Sprinter 01',
        'Refrigerated Medical Van',
        JSON.stringify(['cold_chain_2_8', 'ambient_15_25']),
        2.0,
        8.0,
        250,
        42.3685,
        -71.0865,
        'in_transit'
      ).lastInsertRowid
    );

    insertVehicle.run(
      'CRYO-VAN-02',
      'BioSafe Cold Courier 02',
      'Dual-Zone Cold-Chain Van',
      JSON.stringify(['cold_chain_2_8', 'ultra_cold_minus20', 'ambient_15_25']),
      -30.0,
      25.0,
      300,
      42.3551,
      -71.0656,
      'available'
    );

    insertVehicle.run(
      'PLT-AGIT-03',
      'Apheresis Platelet Shuttle 03',
      'Agitated 20-24C Platelet Carrier',
      JSON.stringify(['platelet_20_24', 'ambient_15_25']),
      20.0,
      24.0,
      80,
      42.3712,
      -71.101,
      'available'
    );

    insertVehicle.run(
      'ULTRA-FRZ-04',
      'SubZero Plasma Transport 04',
      'Ultra-Cold Freezer Van',
      JSON.stringify(['ultra_cold_minus20', 'cold_chain_2_8']),
      -30.0,
      8.0,
      180,
      41.832,
      -71.415,
      'available'
    );

    insertVehicle.run(
      'AMB-MED-05',
      'Regional Pharmacy Express 05',
      'Climate-Controlled Ambient Van',
      JSON.stringify(['ambient_15_25']),
      15.0,
      25.0,
      500,
      42.275,
      -71.755,
      'available'
    );

    insertVehicle.run(
      'CRYO-VAN-06',
      'Metro Emergency Blood Unit 06',
      'Rapid Response Blood Van',
      JSON.stringify(['cold_chain_2_8', 'platelet_20_24']),
      2.0,
      24.0,
      120,
      42.255,
      -71.005,
      'available'
    );

    // 7. Seed Active Transfers (1 In Transit with live telemetry, 1 Awaiting Approvals)
    const insertTransfer = db.prepare(`
      INSERT INTO transfers (
        request_id, supplying_org_id, receiving_org_id, resource_id, batch_id,
        quantity, unit_cost, transport_cost, status, is_blood_transfer
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertApproval = db.prepare(`
      INSERT INTO transfer_approvals (transfer_id, organization_id, role, decision, actor_user_id, comment, decided_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    // Transfer 1: St. Jude -> Metro General (8 units O- PRBC) In Transit
    const tr1 = Number(
      insertTransfer.run(
        req1,
        orgIds['blood@stjudeblood.org'],
        orgIds['ops@metrogeneral.org'],
        resIds['Packed Red Blood Cells (O-)'],
        batchIds['SJ-PRBC-O-904'],
        8,
        245,
        42.5,
        'In Transit',
        1
      ).lastInsertRowid
    );

    insertApproval.run(
      tr1,
      orgIds['blood@stjudeblood.org'],
      'supplier',
      'approved',
      userIds['blood@stjudeblood.org'],
      'Cross-matched O-negative units released from Cambridge Blood Bank.',
      isoHoursOffset(-2)
    );
    insertApproval.run(
      tr1,
      orgIds['ops@metrogeneral.org'],
      'receiver',
      'approved',
      userIds['ops@metrogeneral.org'],
      'Blood bank receiver bay ready for immediate cold-chain intake.',
      isoHoursOffset(-2)
    );

    db.prepare(`
      INSERT INTO stock_reservations (transfer_id, batch_id, organization_id, reserved_quantity, status)
      VALUES (?, ?, ?, 8, 'active')
    `).run(tr1, batchIds['SJ-PRBC-O-904'], orgIds['blood@stjudeblood.org']);

    const route1: [number, number][] = [
      [42.3744, -71.1045],
      [42.3708, -71.0955],
      [42.3672, -71.0842],
      [42.3649, -71.0755],
      [42.3626, -71.0686],
    ];

    const ship1 = Number(
      db.prepare(`
        INSERT INTO shipments (
          transfer_id, vehicle_id, origin_org_id, destination_org_id, route_coords_json,
          route_source, distance_km, eta_minutes, progress_pct, current_lat, current_lng,
          status, cold_chain_violated, dispatched_at
        ) VALUES (?, ?, ?, ?, ?, 'estimated_fallback', 4.2, 11, 55, 42.3672, -71.0842, 'In Transit', 0, ?)
      `).run(
        tr1,
        v1,
        orgIds['blood@stjudeblood.org'],
        orgIds['ops@metrogeneral.org'],
        JSON.stringify(route1),
        isoHoursOffset(-1)
      ).lastInsertRowid
    );

    const insertShipEvt = db.prepare(`
      INSERT INTO shipment_events (shipment_id, event_type, description, actor_org_id, actor_user_id, lat, lng, is_simulated, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    insertShipEvt.run(
      ship1,
      'dispatched',
      'Cold-chain courier departed St. Jude Regional Blood Bank (simulated GPS telemetry).',
      orgIds['blood@stjudeblood.org'],
      userIds['blood@stjudeblood.org'],
      42.3744,
      -71.1045,
      isoHoursOffset(-1)
    );
    insertShipEvt.run(
      ship1,
      'gps_checkpoint',
      'Passed Longfellow Bridge corridor; cold-chain container verified nominal at 3.8C.',
      null,
      null,
      42.3672,
      -71.0842,
      isoHoursOffset(-0.5)
    );

    const insertTemp = db.prepare(`
      INSERT INTO temperature_readings (shipment_id, temperature_c, target_min_c, target_max_c, is_violation, recorded_at, is_simulated)
      VALUES (?, ?, 2.0, 6.0, 0, ?, 1)
    `);
    [3.9, 4.1, 3.8, 3.7, 3.9].forEach((t, i) => {
      insertTemp.run(ship1, t, isoHoursOffset(-1 + i * 0.2));
    });

    // Transfer 2: Harborview Oncology -> Metro General (35 vials Meropenem) Awaiting Approvals
    const tr2 = Number(
      insertTransfer.run(
        req2,
        orgIds['pharmacy@harborview.org'],
        orgIds['ops@metrogeneral.org'],
        resIds['Meropenem 1g IV Vial'],
        batchIds['HV-MERO-319'],
        35,
        24,
        36.0,
        'Awaiting Approvals',
        0
      ).lastInsertRowid
    );
    insertApproval.run(
      tr2,
      orgIds['pharmacy@harborview.org'],
      'supplier',
      'pending',
      null,
      '',
      null
    );
    insertApproval.run(
      tr2,
      orgIds['ops@metrogeneral.org'],
      'receiver',
      'approved',
      userIds['ops@metrogeneral.org'],
      'Receiver pharmacy confirmed storage capacity and shelf-life suitability.',
      isoHoursOffset(-1)
    );

    // 8. Notifications & Audit Logs & Digital Twin Events
    const insertNotif = db.prepare(`
      INSERT INTO notifications (organization_id, category, severity, title, message, link_path, is_read)
      VALUES (?, ?, ?, ?, ?, ?, 0)
    `);

    insertNotif.run(
      orgIds['ops@metrogeneral.org'],
      'shortage',
      'critical',
      'Confirmed Shortage: Packed Red Blood Cells (O-)',
      'Available stock (12 units) is below safety threshold (18 units). Compatible surplus available in network.',
      '/exchange'
    );
    insertNotif.run(
      orgIds['ops@metrogeneral.org'],
      'expiry',
      'warning',
      'Near-Expiry Batch: Albumin Human 20% Solution',
      'Batch ALBM-304C (52 bottles) expires in 5 days. Prioritize clinical usage or verified rapid redistribution.',
      '/inventory'
    );
    insertNotif.run(
      orgIds['ops@metrogeneral.org'],
      'transfer',
      'info',
      'Inbound Transfer In Transit (8 units O- PRBC)',
      'Courier CRYO-VAN-01 from St. Jude Regional Blood Bank is 55% en route (simulated GPS).',
      '/transfers'
    );
    insertNotif.run(
      orgIds['pharmacy@harborview.org'],
      'approval',
      'warning',
      'Supplier Approval Needed: Meropenem 1g IV Vial',
      'Metro General Hospital requested 35 vials from batch HV-MERO-319.',
      '/transfers'
    );
    insertNotif.run(
      orgIds['blood@stjudeblood.org'],
      'transfer',
      'success',
      'Active Dispatch: 8 units O- PRBC to Metro General',
      'Shipment is in transit with nominal 3.8C cold-chain telemetry.',
      '/transfers'
    );

    const insertAudit = db.prepare(`
      INSERT INTO audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, details_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertAudit.run(
      orgIds['ops@metrogeneral.org'],
      userIds['ops@metrogeneral.org'],
      'seed_initialized',
      'organization',
      orgIds['ops@metrogeneral.org'],
      JSON.stringify({ note: 'Initial synthetic workspace provisioned' })
    );
    insertAudit.run(
      orgIds['blood@stjudeblood.org'],
      userIds['blood@stjudeblood.org'],
      'transfer_dispatched',
      'transfer',
      tr1,
      JSON.stringify({ quantity: 8, resource: 'Packed Red Blood Cells (O-)', vehicle: 'CRYO-VAN-01' })
    );

    const insertTwin = db.prepare(`
      INSERT INTO digital_twin_events (event_key, event_type, source_engine, entity_type, entity_id, payload_json, data_source)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertTwin.run(
      `seed:init:tr1`,
      'shipment:in_transit',
      'logistics_engine',
      'shipment',
      ship1,
      JSON.stringify({
        transferId: tr1,
        originOrgId: orgIds['blood@stjudeblood.org'],
        destinationOrgId: orgIds['ops@metrogeneral.org'],
        progressPct: 55,
      }),
      'simulated'
    );
    insertTwin.run(
      `seed:init:req1`,
      'request:created',
      'request_service',
      'resource_request',
      req1,
      JSON.stringify({ orgId: orgIds['ops@metrogeneral.org'], urgency: 'critical' }),
      'reported'
    );
  });

  runSeed();
}
