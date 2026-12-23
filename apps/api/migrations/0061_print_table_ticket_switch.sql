-- 0061：压桌单开关（独立单据：堂食落单时给桌台/前厅的菜品核对单，前台机）
ALTER TABLE print_settings
  ADD COLUMN IF NOT EXISTS table_ticket_enabled boolean NOT NULL DEFAULT true;
