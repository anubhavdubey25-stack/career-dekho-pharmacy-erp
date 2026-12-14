CREATE TABLE IF NOT EXISTS system_settings (
  key VARCHAR(80) PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tenants (
  id SERIAL PRIMARY KEY,
  store_code VARCHAR(40) UNIQUE NOT NULL,
  store_name VARCHAR(200),
  logo_url TEXT,
  address TEXT,
  city_state_pin VARCHAR(150),
  phone VARCHAR(25),
  email VARCHAR(120) NOT NULL,
  gstin VARCHAR(30),
  drug_license_no VARCHAR(150),
  upi_id VARCHAR(120),
  upi_qr_data TEXT,
  bank_name VARCHAR(150),
  bank_account_no VARCHAR(60),
  bank_ifsc VARCHAR(30),
  setup_completed BOOLEAN DEFAULT FALSE,
  subscription_status VARCHAR(30) DEFAULT 'ACTIVE',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS terminal_licenses (
  id SERIAL PRIMARY KEY,
  tenant_id INT REFERENCES tenants(id) ON DELETE CASCADE,
  license_key VARCHAR(120) UNIQUE NOT NULL,
  hardware_fingerprint VARCHAR(255) UNIQUE,
  role VARCHAR(30) DEFAULT 'FULL_ADMIN',
  paired_mobile_id VARCHAR(255),
  is_active BOOLEAN DEFAULT TRUE,
  last_heartbeat TIMESTAMP
);
CREATE TABLE IF NOT EXISTS medicines_master (
  id SERIAL PRIMARY KEY,
  brand_name VARCHAR(200) NOT NULL,
  manufacturer VARCHAR(200),
  salt_composition VARCHAR(255) NOT NULL,
  therapeutic_use VARCHAR(255),
  schedule_type VARCHAR(10) DEFAULT 'NONE',
  is_banned_cdsco BOOLEAN DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS inventory_batches (
  id SERIAL PRIMARY KEY,
  tenant_id INT REFERENCES tenants(id) ON DELETE CASCADE,
  medicine_id INT REFERENCES medicines_master(id),
  batch_no VARCHAR(80) NOT NULL,
  mfg_date VARCHAR(20),
  exp_date DATE NOT NULL,
  hsn_code VARCHAR(20) DEFAULT '30049099',
  gst_percent NUMERIC(5,2) DEFAULT 12.00,
  purchase_rate NUMERIC(10,2) DEFAULT 0,
  mrp NUMERIC(10,2) NOT NULL,
  strip_size INT DEFAULT 10,
  available_units INT NOT NULL CHECK (available_units >= 0)
);
CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  tenant_id INT REFERENCES tenants(id),
  invoice_no VARCHAR(60) UNIQUE NOT NULL,
  public_token VARCHAR(80) UNIQUE NOT NULL,
  customer_name VARCHAR(150),
  customer_age_gender VARCHAR(40),
  customer_mobile VARCHAR(25),
  customer_email VARCHAR(120),
  doctor_name VARCHAR(150),
  doctor_reg_no VARCHAR(80),
  payment_mode VARCHAR(30) DEFAULT 'CASH',
  items_json JSONB NOT NULL,
  taxable_amount NUMERIC(10,2) NOT NULL,
  gst_amount NUMERIC(10,2) NOT NULL,
  total_amount NUMERIC(10,2) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS schedule_h1_register (
  id SERIAL PRIMARY KEY,
  tenant_id INT REFERENCES tenants(id),
  invoice_no VARCHAR(60),
  doctor_reg_no VARCHAR(80),
  patient_details TEXT,
  medicine_name VARCHAR(200),
  quantity INT,
  dispensed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS udhaar_ledger (
  id SERIAL PRIMARY KEY,
  tenant_id INT REFERENCES tenants(id),
  customer_name VARCHAR(150) NOT NULL,
  customer_mobile VARCHAR(25) NOT NULL,
  invoice_no VARCHAR(60),
  entry_type VARCHAR(20) NOT NULL,
  amount NUMERIC(10,2) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS credit_notes (
  id SERIAL PRIMARY KEY,
  tenant_id INT REFERENCES tenants(id),
  invoice_no VARCHAR(60),
  batch_id INT,
  medicine_name VARCHAR(200),
  returned_qty INT NOT NULL,
  refund_amount NUMERIC(10,2) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  tenant_id INT,
  action TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);