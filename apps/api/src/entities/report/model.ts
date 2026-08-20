export interface ReportRow {
  report_id: string;
  install_id: string;
  client_upload_id: string;
  token_hash: string;
  packet_key: string;
  report_key: string;
  screenshot_key: string | null;
  schema_version: number;
  screenshot_content_type: string | null;
  screenshot_byte_length: number | null;
  project_name: string | null;
  environment: string | null;
  page_url: string | null;
  status: 'pending' | 'active' | 'failed';
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  payload_hash: string;
  screenshot_hash: string | null;
}
