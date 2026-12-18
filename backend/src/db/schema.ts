import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export type DbInstance = Database.Database;

export function createDatabase(dbPath?: string): DbInstance {
  const resolvedPath = dbPath || process.env.DB_PATH || path.resolve(process.cwd(), 'data', 'hsc_digital_twin.db');
  if (resolvedPath !== ':memory:') {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(resolvedPath);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  initializeSchema(db);
  return db;
}

export function initializeSchema(db: DbInstance): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      org_type TEXT NOT NULL CHECK (org_type IN ('hospital', 'blood_bank')),
      registration_identifier TEXT NOT NULL UNIQUE,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      address TEXT NOT NULL,
      pin_code TEXT,
      country TEXT NOT NULL DEFAULT 'India',
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      location_method TEXT CHECK (location_method IS NULL OR location_method IN ('geocoded', 'manual_pin', 'browser_geolocation', 'unknown')),
      location_confirmed INTEGER NOT NULL DEFAULT 0,
      location_verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (location_verification_status IN ('unverified', 'verified', 'flagged')),
      location_accuracy_m REAL,
      location_review_flag INTEGER NOT NULL DEFAULT 0,
      location_review_note TEXT,
      contact_person TEXT NOT NULL,
      contact_phone TEXT NOT NULL,
      contact_email TEXT NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified', 'verified', 'suspended')),
      sharing_level TEXT NOT NULL DEFAULT 'matching_only' CHECK (sharing_level IN ('private', 'matching_only', 'network_shared')),
      share_surplus_publicly INTEGER NOT NULL DEFAULT 1,
      share_requests_publicly INTEGER NOT NULL DEFAULT 1,
      notification_prefs_json TEXT NOT NULL DEFAULT '{"shortages":true,"expiry":true,"transfers":true,"cold_chain":true}',
      is_synthetic INTEGER NOT NULL DEFAULT 0,
      last_inventory_sync_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role_title TEXT NOT NULL DEFAULT 'Supply Chain Coordinator',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS resource_catalog (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL CHECK (category IN ('blood_product', 'medicine', 'critical_consumable')),
      unit TEXT NOT NULL,
      is_blood_product INTEGER NOT NULL DEFAULT 0,
      blood_group TEXT,
      component TEXT,
      storage_type TEXT NOT NULL CHECK (storage_type IN ('cold_chain_2_8', 'ultra_cold_minus20', 'platelet_20_24', 'ambient_15_25')),
      min_temp_c REAL NOT NULL,
      max_temp_c REAL NOT NULL,
      default_unit_cost REAL NOT NULL DEFAULT 0,
      standard_shelf_life_days INTEGER NOT NULL DEFAULT 30
    );

    CREATE TABLE IF NOT EXISTS inventory_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      batch_number TEXT NOT NULL,
      total_quantity INTEGER NOT NULL CHECK (total_quantity >= 0),
      reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
      available_quantity INTEGER NOT NULL CHECK (available_quantity >= 0),
      safety_stock INTEGER NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
      transferable_quantity INTEGER NOT NULL DEFAULT 0 CHECK (transferable_quantity >= 0),
      manufacturing_date TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      storage_requirement TEXT NOT NULL,
      unit_cost REAL NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
      is_outdated INTEGER NOT NULL DEFAULT 0,
      last_updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (organization_id, resource_id, batch_number),
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (resource_id) REFERENCES resource_catalog(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS inventory_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      organization_id INTEGER NOT NULL,
      action_type TEXT NOT NULL,
      delta_total INTEGER NOT NULL DEFAULT 0,
      delta_reserved INTEGER NOT NULL DEFAULT 0,
      delta_transferable INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL,
      actor_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE CASCADE,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS historical_consumption (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      usage_date TEXT NOT NULL,
      quantity_used REAL NOT NULL CHECK (quantity_used >= 0),
      is_synthetic INTEGER NOT NULL DEFAULT 0,
      source_label TEXT NOT NULL DEFAULT 'hospital_upload',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (organization_id, resource_id, usage_date),
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (resource_id) REFERENCES resource_catalog(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS forecasting_consents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL UNIQUE,
      consented INTEGER NOT NULL DEFAULT 0,
      consented_at TEXT,
      withdrawn_at TEXT,
      min_history_days_required INTEGER NOT NULL DEFAULT 14,
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS forecast_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      horizon_hours INTEGER NOT NULL CHECK (horizon_hours IN (24, 48, 72)),
      predicted_demand REAL NOT NULL,
      uncertainty_low REAL NOT NULL,
      uncertainty_high REAL NOT NULL,
      model_name TEXT NOT NULL,
      mae_score REAL NOT NULL,
      data_points_used INTEGER NOT NULL,
      is_synthetic_source INTEGER NOT NULL DEFAULT 0,
      stockout_risk TEXT NOT NULL CHECK (stockout_risk IN ('low', 'moderate', 'high', 'critical')),
      generated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (resource_id) REFERENCES resource_catalog(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS resource_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      required_quantity INTEGER NOT NULL CHECK (required_quantity > 0),
      fulfilled_quantity INTEGER NOT NULL DEFAULT 0 CHECK (fulfilled_quantity >= 0),
      urgency TEXT NOT NULL CHECK (urgency IN ('low', 'medium', 'high', 'critical')),
      required_deadline TEXT NOT NULL,
      min_remaining_shelf_life_days INTEGER NOT NULL DEFAULT 7,
      storage_requirement TEXT NOT NULL,
      additional_instructions TEXT NOT NULL DEFAULT '',
      expected_daily_consumption REAL NOT NULL DEFAULT 5,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Matching', 'Matched', 'Awaiting Approval', 'Partially Fulfilled', 'Fulfilled', 'Cancelled', 'Expired')),
      share_with_network INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (resource_id) REFERENCES resource_catalog(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS surplus_declarations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL UNIQUE,
      resource_id INTEGER NOT NULL,
      declared_quantity INTEGER NOT NULL CHECK (declared_quantity >= 0),
      min_remaining_shelf_life_days INTEGER NOT NULL DEFAULT 5,
      note TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      withdrawn_at TEXT,
      declared_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE CASCADE,
      FOREIGN KEY (resource_id) REFERENCES resource_catalog(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS matching_recommendations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER NOT NULL,
      receiving_org_id INTEGER NOT NULL,
      supplying_org_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL,
      recommended_quantity INTEGER NOT NULL,
      eligibility_passed INTEGER NOT NULL,
      rejection_reason TEXT,
      score REAL NOT NULL,
      distance_km REAL NOT NULL,
      estimated_delivery_hours REAL NOT NULL,
      transport_cost REAL NOT NULL,
      unit_cost REAL NOT NULL,
      remaining_shelf_life_days INTEGER NOT NULL,
      explanation_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (request_id) REFERENCES resource_requests(id) ON DELETE CASCADE,
      FOREIGN KEY (receiving_org_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (supplying_org_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS procurement_comparisons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER NOT NULL,
      organization_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      fresh_unit_cost REAL NOT NULL,
      fresh_transport_cost REAL NOT NULL,
      fresh_delivery_hours REAL NOT NULL,
      fresh_shelf_life_days INTEGER NOT NULL,
      redistribution_unit_cost REAL NOT NULL,
      redistribution_transport_cost REAL NOT NULL,
      redistribution_delivery_hours REAL NOT NULL,
      redistribution_shelf_life_days INTEGER NOT NULL,
      existing_usable_inventory INTEGER NOT NULL,
      expected_consumption_before_expiry REAL NOT NULL,
      potential_expiry_loss REAL NOT NULL,
      net_financial_benefit REAL NOT NULL,
      recommendation TEXT NOT NULL,
      rationale TEXT NOT NULL,
      is_blood_product INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (request_id) REFERENCES resource_requests(id) ON DELETE CASCADE,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (resource_id) REFERENCES resource_catalog(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS transfers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER,
      supplying_org_id INTEGER NOT NULL,
      receiving_org_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_cost REAL NOT NULL DEFAULT 0,
      transport_cost REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Awaiting Approvals' CHECK (status IN (
        'Requested', 'Awaiting Approvals', 'Approved', 'Reserved',
        'Dispatched', 'In Transit', 'Delivered', 'Accepted',
        'Rejected', 'Cancelled', 'Delayed', 'Condition Review Required'
      )),
      is_blood_transfer INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (request_id) REFERENCES resource_requests(id) ON DELETE SET NULL,
      FOREIGN KEY (supplying_org_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (receiving_org_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (resource_id) REFERENCES resource_catalog(id) ON DELETE RESTRICT,
      FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS transfer_approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transfer_id INTEGER NOT NULL,
      organization_id INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('supplier', 'receiver')),
      decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'approved', 'rejected')),
      actor_user_id INTEGER,
      comment TEXT NOT NULL DEFAULT '',
      decided_at TEXT,
      UNIQUE (transfer_id, role),
      FOREIGN KEY (transfer_id) REFERENCES transfers(id) ON DELETE CASCADE,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stock_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transfer_id INTEGER NOT NULL UNIQUE,
      batch_id INTEGER NOT NULL,
      organization_id INTEGER NOT NULL,
      reserved_quantity INTEGER NOT NULL CHECK (reserved_quantity > 0),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'consumed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (transfer_id) REFERENCES transfers(id) ON DELETE CASCADE,
      FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE CASCADE,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      supported_storage_types_json TEXT NOT NULL,
      min_temp_c REAL NOT NULL,
      max_temp_c REAL NOT NULL,
      capacity_units INTEGER NOT NULL,
      current_lat REAL NOT NULL,
      current_lng REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'assigned', 'in_transit')),
      is_synthetic INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS shipments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transfer_id INTEGER NOT NULL UNIQUE,
      vehicle_id INTEGER NOT NULL,
      origin_org_id INTEGER NOT NULL,
      destination_org_id INTEGER NOT NULL,
      route_coords_json TEXT NOT NULL,
      route_source TEXT NOT NULL DEFAULT 'estimated_fallback' CHECK (route_source IN ('osrm', 'estimated_fallback')),
      distance_km REAL NOT NULL,
      eta_minutes REAL NOT NULL,
      progress_pct REAL NOT NULL DEFAULT 0,
      current_lat REAL NOT NULL,
      current_lng REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'Preparing' CHECK (status IN ('Preparing', 'Dispatched', 'In Transit', 'Delayed', 'Delivered', 'Condition Review Required', 'Accepted')),
      cold_chain_violated INTEGER NOT NULL DEFAULT 0,
      dispatched_at TEXT,
      delivered_at TEXT,
      accepted_at TEXT,
      FOREIGN KEY (transfer_id) REFERENCES transfers(id) ON DELETE CASCADE,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE RESTRICT,
      FOREIGN KEY (origin_org_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (destination_org_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS shipment_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      description TEXT NOT NULL,
      actor_org_id INTEGER,
      actor_user_id INTEGER,
      lat REAL,
      lng REAL,
      is_simulated INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (shipment_id) REFERENCES shipments(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS temperature_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL,
      temperature_c REAL NOT NULL,
      target_min_c REAL NOT NULL,
      target_max_c REAL NOT NULL,
      is_violation INTEGER NOT NULL DEFAULT 0,
      recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_simulated INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (shipment_id) REFERENCES shipments(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical', 'success')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      link_path TEXT NOT NULL DEFAULT '/dashboard',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      actor_user_id INTEGER,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS digital_twin_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_key TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      source_engine TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      payload_json TEXT NOT NULL,
      data_source TEXT NOT NULL CHECK (data_source IN ('reported', 'predicted', 'simulated', 'synthetic')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const orgCols = db.prepare(`PRAGMA table_info(organizations)`).all() as Array<{ name: string }>;
  const addOrgCol = (name: string, ddl: string) => {
    if (!orgCols.some((c) => c.name === name)) {
      db.exec(`ALTER TABLE organizations ADD COLUMN ${ddl}`);
    }
  };
  addOrgCol('is_synthetic', 'is_synthetic INTEGER NOT NULL DEFAULT 0');
  addOrgCol('pin_code', 'pin_code TEXT');
  addOrgCol('country', "country TEXT NOT NULL DEFAULT 'India'");
  addOrgCol('location_method', 'location_method TEXT');
  addOrgCol('location_confirmed', 'location_confirmed INTEGER NOT NULL DEFAULT 0');
  addOrgCol('location_verification_status', "location_verification_status TEXT NOT NULL DEFAULT 'unverified'");
  addOrgCol('location_accuracy_m', 'location_accuracy_m REAL');
  addOrgCol('location_review_flag', 'location_review_flag INTEGER NOT NULL DEFAULT 0');
  addOrgCol('location_review_note', 'location_review_note TEXT');

  const surplusCols = db.prepare(`PRAGMA table_info(surplus_declarations)`).all() as Array<{ name: string }>;
  if (!surplusCols.some((c) => c.name === 'withdrawn_at')) {
    db.exec(`ALTER TABLE surplus_declarations ADD COLUMN withdrawn_at TEXT`);
  }
}
