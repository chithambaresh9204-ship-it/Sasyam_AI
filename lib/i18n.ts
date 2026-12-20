/**
 * Sasyam AI - Multilingual Internationalization Dictionary (Section 7)
 * Hard requirement: English (EN), Hindi (हिंदी), and Kannada (ಕನ್ನಡ)
 * 100% full coverage across both Authentication and Dashboard views.
 */
import type { MLPredictionOutput } from './ml/predictor';

export type Language = 'en' | 'hi' | 'kn';

export interface Translations {
  // Authentication & Auth View
  auth_brand: string;
  auth_tagline: string;
  auth_desc: string;
  auth_version: string;
  auth_signin_tab: string;
  auth_signup_tab: string;
  auth_user_or_phone: string;
  auth_user_placeholder: string;
  auth_password: string;
  auth_password_placeholder: string;
  auth_remember_me: string;
  auth_forgot_link: string;
  auth_signin_btn: string;
  auth_signing_in: string;
  auth_demo_badge: string;
  auth_demo_fill: string;
  auth_name: string;
  auth_name_placeholder: string;
  auth_new_user: string;
  auth_phone: string;
  auth_email: string;
  auth_new_password: string;
  auth_confirm_password: string;
  auth_signup_btn: string;
  auth_creating: string;
  auth_recovery_eyebrow: string;
  auth_recovery_title: string;
  auth_recovery_desc: string;
  auth_recovery_btn: string;
  auth_recovery_back: string;
  auth_logout_toast: string;
  auth_switch_lang: string;

  // Navigation (All Views)
  nav_dashboard: string;
  nav_my_fields: string;
  nav_soil_monitoring: string;
  nav_weather_forecast: string;
  nav_irrigation_schedule: string;
  nav_alerts: string;
  nav_irrigation_history: string;
  nav_reports: string;
  nav_ingest: string;
  nav_fleet: string;
  nav_historical: string;
  nav_ingestion_logs: string;
  nav_rainskip: string;
  nav_settings: string;
  nav_ml_prediction: string;
  nav_ai_chat: string;
  nav_section_main: string;
  nav_section_farm_mgmt: string;
  nav_section_monitoring: string;
  nav_section_smart_irrigation: string;
  nav_section_account: string;
  nav_today_schedule: string;
  nav_crop_info: string;
  nav_sensor_management: string;
  nav_sensor_history: string;
  nav_alerts_push: string;
  nav_irrigation_management: string;
  nav_farmer_profile: string;
  nav_language_settings: string;
  nav_logout: string;
  sched_title: string;
  sched_subtitle: string;
  sched_add_task: string;
  sched_edit_task: string;
  sched_total_tasks: string;
  sched_completed_tasks: string;
  sched_pending_tasks: string;
  sched_planned_hours: string;
  sched_empty_title: string;
  sched_empty_desc: string;
  sched_free_time: string;
  sched_task_name: string;
  sched_task_desc: string;
  sched_select_field: string;
  sched_all_fields: string;
  sched_date: string;
  sched_start_time: string;
  sched_end_time: string;
  sched_duration_mins: string;
  sched_mode_end_time: string;
  sched_mode_duration: string;
  sched_overnight: string;
  sched_category: string;
  sched_notes: string;
  sched_save_task: string;
  sched_update_task: string;
  sched_cancel: string;
  sched_mark_done: string;
  sched_mark_pending: string;
  sched_edit: string;
  sched_delete: string;
  sched_completed_badge: string;
  sched_pending_badge: string;
  sched_conflict_confirm: string;
  sched_cat_field_inspection: string;
  sched_cat_irrigation: string;
  sched_cat_sowing: string;
  sched_cat_fertilizer: string;
  sched_cat_spraying: string;
  sched_cat_weeding: string;
  sched_cat_harvesting: string;
  sched_cat_crop_monitoring: string;
  sched_cat_other: string;
  chat_new_chat: string;
  chat_save_chat: string;
  chat_saved_chats: string;
  chat_saved_success: string;
  chat_drawer_title: string;
  chat_drawer_subtitle: string;
  ml_title: string;
  ml_subtitle: string;
  ml_field_select_label: string;
  ml_moisture_input_label: string;
  ml_btn_predict: string;
  ml_predicting: string;
  ml_use_sensor: string;
  ml_result_level: string;
  ml_result_depth: string;
  ml_result_volume: string;
  ml_result_duration: string;
  ml_reason_title: string;
  ml_score_label: string;
  ml_deficit_label: string;
  ml_reason_soil_title: string;
  ml_reason_crop_title: string;
  ml_reason_weather_title: string;
  ml_reason_action_title: string;
  ml_fao_engine: string;
  ml_model_certainty: string;
  ml_water_depth_sub: string;
  ml_volume_sub: string;
  ml_duration_sub: string;
  ml_deficit_sub: string;
  ml_tier_stress: string;
  ml_tier_depletion: string;
  ml_tier_optimal: string;
  ml_action_irrigate_full: string;
  ml_action_reduce_dose: string;
  ml_action_hold_optimal: string;
  ml_action_skip_rain: string;
  ml_architecture_label: string;
  ml_architecture_val: string;
  ml_accuracy: string;
  ml_f1_score: string;
  ml_mae: string;
  ml_selected: string;
  ml_acres: string;
  ml_pwp_label: string;
  ml_fc_label: string;
  ml_drawer_close: string;
  ml_eval_desc: string;
  ml_pump_idle: string;
  ml_top_btn: string;
  ml_db_badge: string;
  ml_ensemble_badge: string;
  ml_score_title: string;
  ml_tier_saturated: string;
  badge_postgres_active: string;
  badge_sqlite_active: string;
  badge_dual_engine: string;
  api_docs_label: string;
  nav_sign_out: string;

  // Header & Identity
  app_title: string;
  app_subtitle: string;
  plot_label: string;
  field_id: string;
  sensor_id: string;
  farmer: string;
  crop_stage: string;
  soil_area: string;
  coordinates: string;
  quick_select_field: string;
  active_db_label: string;

  // Stats Strip
  stat_moisture: string;
  stat_moisture_sub: string;
  stat_temp: string;
  stat_temp_sub: string;
  stat_battery: string;
  stat_battery_sub: string;
  stat_sync: string;
  stat_sync_fresh: string;
  stat_sync_stale: string;
  stat_sync_sub: string;

  // Chart
  chart_eyebrow: string;
  chart_title: string;
  chart_interpolate_on: string;
  chart_interpolate_off: string;
  chart_export_csv: string;
  chart_pump_active: string;
  chart_legend_active: string;
  chart_legend_standard: string;
  chart_fc_target: string;
  chart_no_verified_data: string;
  data_unavailable: string;

  // Weather & Rain-Skip
  weather_eyebrow: string;
  weather_title: string;
  weather_skip: string;
  weather_proceed: string;
  weather_reduce: string;
  weather_unavailable: string;
  weather_rain_48h: string;
  weather_savings: string;
  weather_threshold: string;
  weather_conserved: string;
  weather_forecast_5day: string;
  weather_engine: string;
  pump_override_active: string;
  pump_override_idle: string;
  btn_sync_weather: string;
  btn_syncing: string;

  // Telemetry Engine & Audit Log
  engine_eyebrow: string;
  engine_title: string;
  filter_all: string;
  filter_accepted: string;
  filter_flagged: string;
  filter_rejected: string;
  queue_buffer: string;
  queue_processed: string;
  queue_accepted: string;
  queue_flagged: string;
  queue_rejected: string;

  // Simulator
  sim_eyebrow: string;
  sim_title: string;
  sim_sub: string;
  sim_1_title: string;
  sim_1_sub: string;
  sim_2_title: string;
  sim_2_sub: string;
  sim_3_title: string;
  sim_3_sub: string;
  sim_4_title: string;
  sim_4_sub: string;
  sim_5_title: string;
  sim_5_sub: string;

  // Field Registration Modal & Views
  modal_register_field_title: string;
  modal_register_field_desc: string;
  modal_field_name: string;
  modal_farmer_id: string;
  modal_lat: string;
  modal_lon: string;
  modal_crop_type: string;
  modal_crop_stage: string;
  modal_soil_type: string;
  modal_area: string;
  modal_sensor_id: string;
  modal_btn_save: string;
  modal_btn_cancel: string;
  modal_creating: string;

  // Telemetry Ingestion View
  ingest_title: string;
  ingest_desc: string;
  ingest_rest_tab: string;
  ingest_batch_tab: string;
  ingest_sensor_label: string;
  ingest_field_label: string;
  ingest_moisture_label: string;
  ingest_temp_label: string;
  ingest_battery_label: string;
  ingest_pump_label: string;
  ingest_submit_btn: string;
  ingest_submitting: string;
  ingest_batch_placeholder: string;
  ingest_batch_submit: string;

  // Sensor Fleet View
  fleet_title: string;
  fleet_desc: string;
  fleet_sensor_col: string;
  fleet_field_col: string;
  fleet_model_col: string;
  fleet_battery_col: string;
  fleet_last_seen_col: string;
  fleet_status_col: string;

  // Ingestion Logs & DLQ View
  logs_title: string;
  logs_desc: string;
  logs_col_id: string;
  logs_col_time: string;
  logs_col_source: string;
  logs_col_sensor: string;
  logs_col_status: string;
  logs_col_code: string;
  logs_col_detail: string;
  dlq_title: string;
  dlq_retry_btn: string;

  // Rain-Skip View
  rainskip_title: string;
  rainskip_desc: string;
  rainskip_formula_title: string;
  rainskip_advisory_status: string;

  // Actions
  action_register_field: string;
  action_sign_in: string;
  action_switch_account: string;
  action_sign_out: string;
  action_cancel: string;
  action_save: string;

  // Settings & Profile
  settings_title: string;
  settings_sub: string;
  settings_lang_label: string;
  settings_lang_desc: string;
  settings_profile_title: string;
  settings_telemetry_title: string;
}

export const DICTIONARY: Record<Language, Translations> = {
  en: {
    auth_brand: 'Sasyam AI',
    auth_tagline: 'Precision Irrigation & Weather-Aware Telemetry for Smarter Indian Agriculture.',
    auth_desc: 'Continuously ingesting microclimate data, soil water dynamics, and forecast models to eliminate crop water stress while conserving groundwater.',
    auth_version: 'v2.0 • Sensor Ingestion & Farm Scope Engine',
    auth_signin_tab: 'Sign In',
    auth_signup_tab: 'Create Account',
    auth_user_or_phone: 'Username or Mobile',
    auth_user_placeholder: 'e.g. farmer_sethu or 9876543210',
    auth_password: 'Password',
    auth_password_placeholder: 'Enter password',
    auth_remember_me: 'Keep me signed in (30 days)',
    auth_forgot_link: 'Forgot password?',
    auth_signin_btn: 'Sign In to Farm Telemetry',
    auth_signing_in: 'Authenticating...',
    auth_demo_badge: 'Quick Demo Access',
    auth_demo_fill: 'Use Demo: farmer_sethu / DemoFarmer@123',
    auth_name: 'Full Legal Name',
    auth_name_placeholder: 'e.g. Sethu Raman',
    auth_new_user: 'Desired Username',
    auth_phone: 'Mobile Number (10 digits)',
    auth_email: 'Email Address',
    auth_new_password: 'Password (min 8 chars)',
    auth_confirm_password: 'Confirm Password',
    auth_signup_btn: 'Create Farm Account',
    auth_creating: 'Creating account...',
    auth_recovery_eyebrow: 'PASSWORD RECOVERY',
    auth_recovery_title: 'Reset Password',
    auth_recovery_desc: 'Enter your registered username, mobile number, or email to receive reset instructions.',
    auth_recovery_btn: 'Send Reset Instructions',
    auth_recovery_back: 'Back to Sign In',
    auth_logout_toast: 'Signed out successfully',
    auth_switch_lang: 'Language',

    nav_dashboard: 'Dashboard',
    nav_my_fields: 'Field Registry',
    nav_soil_monitoring: 'Soil Monitoring',
    nav_weather_forecast: 'Weather Forecast',
    nav_irrigation_schedule: 'Irrigation Schedule',
    nav_alerts: 'Alerts & Notifications',
    nav_irrigation_history: 'Irrigation History',
    nav_reports: 'Reports & Analytics',
    nav_ingest: 'Ingest Telemetry',
    nav_fleet: 'Sensor Fleet',
    nav_historical: 'Historical Analytics',
    nav_ingestion_logs: 'Ingestion Logs & DLQ',
    nav_rainskip: 'Rain-Skip Advisory',
    nav_settings: 'Farmer Profile & Settings',
    nav_ml_prediction: 'ML Irrigation Advisor',
    nav_ai_chat: 'AI AgriTech Copilot',
    nav_section_main: 'MAIN',
    nav_section_farm_mgmt: 'FARM MANAGEMENT',
    nav_section_monitoring: 'MONITORING',
    nav_section_smart_irrigation: 'SMART IRRIGATION',
    nav_section_account: 'ACCOUNT',
    nav_today_schedule: "Today's Schedule",
    nav_crop_info: 'Crop Information',
    nav_sensor_management: 'Sensor Management',
    nav_sensor_history: 'Sensor History',
    nav_alerts_push: 'Alerts & Push',
    nav_irrigation_management: 'Irrigation Management',
    nav_farmer_profile: 'Farmer Profile',
    nav_language_settings: 'Language Settings',
    nav_logout: 'Logout',
    sched_title: "Today's Schedule",
    sched_subtitle: 'Plan and track your daily farm activities in one simple timeline.',
    sched_add_task: 'Add Task',
    sched_edit_task: 'Edit Task',
    sched_total_tasks: 'Total Tasks',
    sched_completed_tasks: 'Completed Tasks',
    sched_pending_tasks: 'Pending Tasks',
    sched_planned_hours: 'Planned Work Hours',
    sched_empty_title: 'No farm tasks planned for this day',
    sched_empty_desc: 'Tap "Add Task" to schedule inspections, irrigation, sowing, or field work.',
    sched_free_time: 'Free time',
    sched_task_name: 'Task Name',
    sched_task_desc: 'Description (optional)',
    sched_select_field: 'Farm / Field',
    sched_all_fields: 'General / All Farms',
    sched_date: 'Task Date',
    sched_start_time: 'Start Time',
    sched_end_time: 'End Time',
    sched_duration_mins: 'Duration (minutes)',
    sched_mode_end_time: 'Set End Time',
    sched_mode_duration: 'Set Duration',
    sched_overnight: 'Task continues past midnight (overnight)',
    sched_category: 'Task Category',
    sched_notes: 'Notes (optional)',
    sched_save_task: 'Save Task',
    sched_update_task: 'Update Task',
    sched_cancel: 'Cancel',
    sched_mark_done: 'Complete',
    sched_mark_pending: 'Reopen',
    sched_edit: 'Edit',
    sched_delete: 'Delete',
    sched_completed_badge: 'Completed',
    sched_pending_badge: 'Pending',
    sched_conflict_confirm: 'Save Anyway (Keep Overlap)',
    sched_cat_field_inspection: 'Field inspection',
    sched_cat_irrigation: 'Irrigation',
    sched_cat_sowing: 'Sowing',
    sched_cat_fertilizer: 'Fertilizer application',
    sched_cat_spraying: 'Spraying',
    sched_cat_weeding: 'Weeding',
    sched_cat_harvesting: 'Harvesting',
    sched_cat_crop_monitoring: 'Crop monitoring',
    sched_cat_other: 'Other',
    chat_new_chat: '+ New Chat',
    chat_save_chat: '💾 Save Chat',
    chat_saved_chats: '📁 Saved Chats',
    chat_saved_success: 'Chat conversation saved successfully!',
    chat_drawer_title: 'Sasyam AI Agritech Copilot',
    chat_drawer_subtitle: 'Sarvam AI Indic LLM • Precision Irrigation Assistant',
    ml_title: 'Field Irrigation Advisory',
    ml_subtitle: 'Rule-based guidance uses fresh, verified sensor and forecast data. Recommendations are advisory; no model accuracy is claimed.',
    ml_field_select_label: 'Select Target Agricultural Plot',
    ml_moisture_input_label: 'Input Soil Moisture Percentage (% VWC)',
    ml_btn_predict: 'Run ML Irrigation Analysis',
    ml_predicting: 'Evaluating Soil & Meteorological Models...',
    ml_use_sensor: '⚡ Fill Live Sensor Moisture',
    ml_result_level: 'Recommended Irrigation Level',
    ml_result_depth: 'Water Depth to Apply',
    ml_result_volume: 'Total Field Water Volume',
    ml_result_duration: 'Pump Operating Run-Time',
    ml_reason_title: 'Scientific Reasoning & Score Breakdown',
    ml_score_label: 'Available Water Capacity (AWC) Score',
    ml_deficit_label: 'Moisture Deficit to Field Capacity',
    ml_reason_soil_title: '1. Soil Water Balance Analysis',
    ml_reason_crop_title: '2. Crop Physiological Demand',
    ml_reason_weather_title: '3. 48-Hour Meteorological Forecast Influence',
    ml_reason_action_title: '4. Recommended Action & Dosage Justification',
    ml_fao_engine: 'FAO-56 Irrigation Engine',
    ml_model_certainty: 'Confidence: not validated',
    ml_water_depth_sub: 'Net irrigation depth required',
    ml_volume_sub: 'Based on {area} Acres plot',
    ml_duration_sub: 'Requires an owner-configured measured flow rate',
    ml_deficit_sub: '({deficit}% deficit to reach Field Capacity)',
    ml_tier_stress: 'High Water Stress',
    ml_tier_depletion: 'Moderate Depletion',
    ml_tier_optimal: 'Optimal Root Zone',
    ml_action_irrigate_full: 'Full Irrigation Required — Root Zone Depleted',
    ml_action_reduce_dose: 'Reduced Dose — Partial Rain Offset',
    ml_action_hold_optimal: 'Optimal Moisture — Withhold Watering',
    ml_action_skip_rain: 'Rain-Skip Active — Significant Rain Forecast',
    ml_architecture_label: 'Ensemble Architecture:',
    ml_architecture_val: 'Rule-based agronomic checks (not a trained model)',
    ml_accuracy: 'Accuracy not validated',
    ml_f1_score: 'F1 not available',
    ml_mae: 'MAE not available',
    ml_selected: 'Selected:',
    ml_acres: 'Acres',
    ml_pwp_label: 'Permanent Wilting Point',
    ml_fc_label: 'Field Capacity',
    ml_drawer_close: 'Close ML Advisor',
    ml_eval_desc: 'Evaluates water balance only when required verified inputs are available.',
    ml_pump_idle: '0 min (Pump Idle)',
    ml_top_btn: '🤖 ML Irrigation Advisor ↗',
    ml_db_badge: 'Database Backend',
    ml_ensemble_badge: 'Rule-based Advisory',
    ml_score_title: 'Score:',
    ml_tier_saturated: 'Field Capacity (80-100%)',
    badge_postgres_active: 'PostgreSQL Active',
    badge_sqlite_active: 'SQLite WAL Active',
    badge_dual_engine: 'PostgreSQL Dual Engine',
    api_docs_label: 'API Docs (Swagger UI)',
    nav_sign_out: 'Sign Out',

    app_title: 'Sasyam AI',
    app_subtitle: 'Telemetry & Weather Engine',
    plot_label: 'Plot:',
    field_id: 'FIELD IDENTIFIER',
    sensor_id: 'SENSOR NODE',
    farmer: 'Farmer',
    crop_stage: 'Crop & Stage',
    soil_area: 'Soil & Area',
    coordinates: 'Coordinates',
    quick_select_field: 'Switch Field Plot',
    active_db_label: 'Database Backend',

    stat_moisture: 'SOIL MOISTURE',
    stat_moisture_sub: 'Optimal Range',
    stat_temp: 'SOIL TEMPERATURE',
    stat_temp_sub: 'Root zone 15cm • Biological activity',
    stat_battery: 'BATTERY CELL',
    stat_battery_sub: 'Solar charge • LiFePO4',
    stat_sync: 'TELEMETRY SYNC',
    stat_sync_fresh: 'FRESH',
    stat_sync_stale: 'STALE',
    stat_sync_sub: 'Within SLA (< 15m) • Dual-Sync Engine',

    chart_eyebrow: 'HISTORICAL TELEMETRY',
    chart_title: '7-Day Soil Moisture Trend',
    chart_interpolate_on: 'Interpolate: ON',
    chart_interpolate_off: 'Interpolate: OFF',
    chart_export_csv: 'Export CSV',
    chart_pump_active: 'PUMP ON',
    chart_legend_active: 'Darker sage: Automated irrigation active',
    chart_legend_standard: 'Lighter sage: Standard sensor readings',
    chart_fc_target: 'Target Field Capacity',
    chart_no_verified_data: 'No verified live telemetry is available.',
    data_unavailable: 'Unavailable',

    weather_eyebrow: 'AGRONOMIC ADVISORY',
    weather_title: 'Weather & Rain-Skip',
    weather_skip: 'SKIP IRRIGATION',
    weather_proceed: 'PROCEED',
    weather_reduce: 'REDUCE DOSE',
    weather_unavailable: 'NO VERIFIED ADVISORY',
    weather_rain_48h: '48h Rainfall Sum',
    weather_savings: 'Estimated Savings',
    weather_threshold: 'Threshold: 5.0 mm',
    weather_conserved: 'Conserved groundwater',
    weather_forecast_5day: '5-Day Forecast Breakdown',
    weather_engine: 'Open-Meteo Dual Grid Engine',
    pump_override_active: 'PUMP ACTIVE (4.5 mm/h)',
    pump_override_idle: 'PUMP IDLE (Valve Closed)',
    btn_sync_weather: 'Sync Weather',
    btn_syncing: 'Syncing...',

    engine_eyebrow: 'TELEMETRY ENGINE',
    engine_title: 'Live Ingestion Audit Log',
    filter_all: 'ALL',
    filter_accepted: 'ACCEPTED',
    filter_flagged: 'FLAGGED',
    filter_rejected: 'REJECTED',
    queue_buffer: 'Queue Buffer',
    queue_processed: 'Processed',
    queue_accepted: 'Accepted',
    queue_flagged: 'Flagged',
    queue_rejected: 'Rejected',

    sim_eyebrow: 'TEST HARNESS',
    sim_title: 'Pipeline Injector',
    sim_sub: 'Inject synthetic sensor events to test dual-write, filtering & alerting.',
    sim_1_title: '1. Ingest Valid REST Packet',
    sim_1_sub: 'Compliant payload: 202 Accepted & dual-write',
    sim_2_title: '2. Simulate MQTT Node Tick',
    sim_2_sub: 'Publishes to telemetry topic',
    sim_3_title: '3. Inject Moisture Spike (+25%)',
    sim_3_sub: 'Tests statistical outlier detection (FLAGGED)',
    sim_4_title: '4. Inject Out-of-Bounds Error',
    sim_4_sub: 'Moisture 145%: REJECTED & dead-letter routing',
    sim_5_title: '5. Test Deduplication',
    sim_5_sub: 'Re-sends identical (sensorId, timestamp) key',

    modal_register_field_title: 'Register New Field Plot',
    modal_register_field_desc: 'Add a new farm boundary, crop assignment, and dedicated sensor node.',
    modal_field_name: 'Plot / Field Name',
    modal_farmer_id: 'Farmer Owner ID',
    modal_lat: 'Latitude',
    modal_lon: 'Longitude',
    modal_crop_type: 'Crop Type',
    modal_crop_stage: 'Crop Stage (FAO-56)',
    modal_soil_type: 'Soil Profile',
    modal_area: 'Area in Acres',
    modal_sensor_id: 'Dedicated Sensor ID',
    modal_btn_save: 'Save Field Plot',
    modal_btn_cancel: 'Cancel',
    modal_creating: 'Registering...',

    ingest_title: 'Manual & Gateway Telemetry Ingestion',
    ingest_desc: 'Submit direct sensor packets or batch arrays to test validation, normalization, and database storage.',
    ingest_rest_tab: 'Single Packet Ingest',
    ingest_batch_tab: 'Batch Array Upload',
    ingest_sensor_label: 'Sensor Hardware ID',
    ingest_field_label: 'Target Field ID',
    ingest_moisture_label: 'Soil Moisture (%)',
    ingest_temp_label: 'Soil Temp (°C)',
    ingest_battery_label: 'Battery Level (%)',
    ingest_pump_label: 'Current Pump State',
    ingest_submit_btn: 'Transmit Ingest Packet',
    ingest_submitting: 'Processing...',
    ingest_batch_placeholder: 'Paste JSON array of telemetry objects...',
    ingest_batch_submit: 'Upload Telemetry Batch',

    fleet_title: 'IoT Sensor Node Fleet',
    fleet_desc: 'Real-time heartbeat, battery health, and sync freshness across all field-deployed telemetry nodes.',
    fleet_sensor_col: 'Sensor Node',
    fleet_field_col: 'Assigned Plot',
    fleet_model_col: 'Hardware Model',
    fleet_battery_col: 'Battery Gauge',
    fleet_last_seen_col: 'Last Heartbeat',
    fleet_status_col: 'Health Status',

    logs_title: 'Ingestion Audit Logs & Dead-Letter Queue',
    logs_desc: 'Trace every incoming packet, check rejection codes, and re-process dead-letter queue records.',
    logs_col_id: 'Packet ID',
    logs_col_time: 'Timestamp',
    logs_col_source: 'Source',
    logs_col_sensor: 'Sensor',
    logs_col_status: 'Status',
    logs_col_code: 'Code',
    logs_col_detail: 'Validation Detail',
    dlq_title: 'Dead-Letter Queue (Failed Packets)',
    dlq_retry_btn: 'Retry Packet',

    rainskip_title: 'Weather-Aware Rain-Skip Engine',
    rainskip_desc: 'Automated 48-hour precipitation forecasting compared against crop water demand to protect soil and save water.',
    rainskip_formula_title: 'Agronomic Rain-Skip Decision Rule',
    rainskip_advisory_status: 'Automated Advisory Status',

    action_register_field: 'Register Field',
    action_sign_in: 'Sign In',
    action_switch_account: 'Switch Account',
    action_sign_out: 'Sign Out',
    action_cancel: 'Cancel',
    action_save: 'Save Changes',

    settings_title: 'Farmer Profile & Application Settings',
    settings_sub: 'Configure application preferences, primary language, and telemetry notifications.',
    settings_lang_label: 'Display Language (भाषा / ಭಾಷೆ)',
    settings_lang_desc: 'Select preferred language across all authenticated views. Data values and units remain standardized.',
    settings_profile_title: 'Profile & Farm Association',
    settings_telemetry_title: 'Ingestion & Telemetry SLAs',
  },

  hi: {
    auth_brand: 'सस्यम एआई',
    auth_tagline: 'स्मार्ट भारतीय कृषि के लिए सटीक सिंचाई और मौसम-सचेत टेलीमेट्री।',
    auth_desc: 'फसल जल तनाव को दूर करने और भूजल का संरक्षण करने के लिए सूक्ष्म जलवायु डेटा, मृदा जल गतिशीलता और पूर्वानुमान मॉडल का निरंतर अंतर्ग्रहण।',
    auth_version: 'v2.0 • सेंसर अंतर्ग्रहण व फार्म स्कोप इंजन',
    auth_signin_tab: 'साइन इन',
    auth_signup_tab: 'नया खाता बनाएं',
    auth_user_or_phone: 'उपयोगकर्ता नाम या मोबाइल',
    auth_user_placeholder: 'उदा. farmer_sethu या 9876543210',
    auth_password: 'पासवर्ड',
    auth_password_placeholder: 'पासवर्ड दर्ज करें',
    auth_remember_me: 'मुझे 30 दिनों तक साइन इन रखें',
    auth_forgot_link: 'पासवर्ड भूल गए?',
    auth_signin_btn: 'फार्म टेलीमेट्री में साइन इन करें',
    auth_signing_in: 'प्रमाणीकरण हो रहा है...',
    auth_demo_badge: 'त्वरित डेमो पहुंच',
    auth_demo_fill: 'डेमो उपयोग करें: farmer_sethu / DemoFarmer@123',
    auth_name: 'पूरा कानूनी नाम',
    auth_name_placeholder: 'उदा. सेतु रामन',
    auth_new_user: 'वांछित उपयोगकर्ता नाम',
    auth_phone: 'मोबाइल नंबर (10 अंक)',
    auth_email: 'ईमेल पता',
    auth_new_password: 'पासवर्ड (न्यूनतम 8 वर्ण)',
    auth_confirm_password: 'पासवर्ड की पुष्टि करें',
    auth_signup_btn: 'फार्म खाता बनाएं',
    auth_creating: 'खाता बनाया जा रहा है...',
    auth_recovery_eyebrow: 'पासवर्ड पुनर्प्राप्ति',
    auth_recovery_title: 'पासवर्ड रीसेट करें',
    auth_recovery_desc: 'रीसेट निर्देश प्राप्त करने के लिए अपना पंजीकृत उपयोगकर्ता नाम, मोबाइल नंबर या ईमेल दर्ज करें।',
    auth_recovery_btn: 'रीसेट निर्देश भेजें',
    auth_recovery_back: 'साइन इन पर वापस जाएं',
    auth_logout_toast: 'सफलतापूर्वक साइन आउट किया गया',
    auth_switch_lang: 'भाषा',

    nav_dashboard: 'डैशबोर्ड',
    nav_my_fields: 'खेत रजिस्ट्री',
    nav_soil_monitoring: 'मृदा निगरानी',
    nav_weather_forecast: 'मौसम पूर्वानुमान',
    nav_irrigation_schedule: 'सिंचाई समय-सारणी',
    nav_alerts: 'अलर्ट व सूचनाएं',
    nav_irrigation_history: 'सिंचाई इतिहास',
    nav_reports: 'रिपोर्ट व विश्लेषण',
    nav_ingest: 'डेटा अंतर्ग्रहण',
    nav_fleet: 'सेंसर फ्लीट',
    nav_historical: 'ऐतिहासिक विश्लेषण',
    nav_ingestion_logs: 'अंतर्ग्रहण लॉग व DLQ',
    nav_rainskip: 'वर्षा-रोक सलाह',
    nav_settings: 'किसान प्रोफ़ाइल व सेटिंग्स',
    nav_ml_prediction: 'एमएल सिंचाई सलाहकार',
    nav_ai_chat: 'एआई कृषि कोपायलट',
    nav_section_main: 'मुख्य',
    nav_section_farm_mgmt: 'फार्म प्रबंधन',
    nav_section_monitoring: 'निगरानी',
    nav_section_smart_irrigation: 'स्मार्ट सिंचाई',
    nav_section_account: 'खाता',
    nav_today_schedule: 'आज का शेड्यूल',
    nav_crop_info: 'फसल जानकारी',
    nav_sensor_management: 'सेंसर प्रबंधन',
    nav_sensor_history: 'सेंसर इतिहास',
    nav_alerts_push: 'अलर्ट और पुश',
    nav_irrigation_management: 'सिंचाई प्रबंधन',
    nav_farmer_profile: 'किसान प्रोफ़ाइल',
    nav_language_settings: 'भाषा सेटिंग्स',
    nav_logout: 'लॉग आउट',
    sched_title: 'आज का शेड्यूल',
    sched_subtitle: 'अपने दैनिक कृषि कार्यों की योजना और समयरेखा यहाँ देखें।',
    sched_add_task: 'कार्य जोड़ें',
    sched_edit_task: 'कार्य संपादित करें',
    sched_total_tasks: 'कुल कार्य',
    sched_completed_tasks: 'पूर्ण कार्य',
    sched_pending_tasks: 'लंबित कार्य',
    sched_planned_hours: 'नियोजित कार्य घंटे',
    sched_empty_title: 'इस दिन के लिए कोई कृषि कार्य नहीं है',
    sched_empty_desc: 'निरीक्षण, सिंचाई, बुवाई या खेत का काम जोड़ने के लिए "कार्य जोड़ें" दबाएं।',
    sched_free_time: 'खाली समय',
    sched_task_name: 'कार्य का नाम',
    sched_task_desc: 'विवरण (वैकल्पिक)',
    sched_select_field: 'फार्म / खेत',
    sched_all_fields: 'सामान्य / सभी खेत',
    sched_date: 'कार्य की तारीख',
    sched_start_time: 'शुरू होने का समय',
    sched_end_time: 'समाप्ति समय',
    sched_duration_mins: 'अवधि (मिनट)',
    sched_mode_end_time: 'समाप्ति समय चुनें',
    sched_mode_duration: 'अवधि चुनें',
    sched_overnight: 'कार्य मध्यरात्रि के बाद तक चलता है',
    sched_category: 'कार्य श्रेणी',
    sched_notes: 'नोट्स (वैकल्पिक)',
    sched_save_task: 'कार्य सहेजें',
    sched_update_task: 'कार्य अपडेट करें',
    sched_cancel: 'रद्द करें',
    sched_mark_done: 'पूर्ण करें',
    sched_mark_pending: 'पुनः खोलें',
    sched_edit: 'संपादित करें',
    sched_delete: 'हटाएं',
    sched_completed_badge: 'पूर्ण',
    sched_pending_badge: 'लंबित',
    sched_conflict_confirm: 'ओवरलैप के साथ सहेजें',
    sched_cat_field_inspection: 'खेत निरीक्षण',
    sched_cat_irrigation: 'सिंचाई',
    sched_cat_sowing: 'बुवाई',
    sched_cat_fertilizer: 'उर्वरक प्रयोग',
    sched_cat_spraying: 'छिड़काव',
    sched_cat_weeding: 'निराई',
    sched_cat_harvesting: 'कटाई',
    sched_cat_crop_monitoring: 'फसल निगरानी',
    sched_cat_other: 'अन्य',
    chat_new_chat: '+ नई चैट',
    chat_save_chat: '💾 चैट सहेजें',
    chat_saved_chats: '📁 सहेजी गई चैट',
    chat_saved_success: 'चैट बातचीत सफलतापूर्वक सहेजी गई!',
    chat_drawer_title: 'सस्यम एआई कृषि कोपायलट',
    chat_drawer_subtitle: 'सर्वम एआई इंडिक एलएलएम • सटीक सिंचाई सहायक',
    ml_title: 'खेत के लिए सिंचाई सलाह',
    ml_subtitle: 'नियम-आधारित सलाह केवल ताज़ा, सत्यापित सेंसर और मौसम डेटा का उपयोग करती है। यह सलाह है; मॉडल की सटीकता का दावा नहीं किया जाता।',
    ml_field_select_label: 'कृषि क्षेत्र / प्लॉट चुनें',
    ml_moisture_input_label: 'मृदा नमी प्रतिशत (% VWC) दर्ज करें',
    ml_btn_predict: 'एमएल सिंचाई विश्लेषण चलाएं',
    ml_predicting: 'मॉडल विश्लेषण जारी है...',
    ml_use_sensor: '⚡ लाइव सेंसर नमी भरें',
    ml_result_level: 'अनुशंसित सिंचाई स्तर',
    ml_result_depth: 'आवश्यक पानी की गहराई',
    ml_result_volume: 'कुल पानी की मात्रा',
    ml_result_duration: 'पंप चलाने का समय',
    ml_reason_title: 'वैज्ञानिक कारण और स्कोर विश्लेषण',
    ml_score_label: 'उपलब्ध जल क्षमता (AWC) स्कोर',
    ml_deficit_label: 'क्षेत्र क्षमता (FC) तक नमी की कमी',
    ml_reason_soil_title: '1. मृदा जल संतुलन विश्लेषण',
    ml_reason_crop_title: '2. फसल की शारीरिक जल आवश्यकता',
    ml_reason_weather_title: '3. 48-घंटे के मौसम पूर्वानुमान का प्रभाव',
    ml_reason_action_title: '4. अनुशंसित कार्रवाई और खुराक औचित्य',
    ml_fao_engine: 'एफएओ-56 सिंचाई इंजन',
    ml_model_certainty: 'विश्वसनीयता: सत्यापित नहीं',
    ml_water_depth_sub: 'आवश्यक शुद्ध सिंचाई गहराई',
    ml_volume_sub: '{area} एकड़ क्षेत्र के आधार पर',
    ml_duration_sub: 'मालिक द्वारा मापी गई प्रवाह दर आवश्यक है',
    ml_deficit_sub: '(क्षेत्र क्षमता FC तक {deficit}% की कमी)',
    ml_tier_stress: 'गंभीर जल तनाव',
    ml_tier_depletion: 'मध्यम नमी कमी',
    ml_tier_optimal: 'इष्टतम नमी स्तर',
    ml_action_irrigate_full: 'पूर्ण सिंचाई आवश्यक — जड़-क्षेत्र सूखा',
    ml_action_reduce_dose: 'घटी हुई खुराक — आंशिक वर्षा ऑफसेट',
    ml_action_hold_optimal: 'इष्टतम नमी — पानी देने की आवश्यकता नहीं',
    ml_action_skip_rain: 'वर्षा-बचाव सक्रिय — भारी वर्षा का पूर्वानुमान',
    ml_architecture_label: 'मॉडल आर्किटेक्चर:',
    ml_architecture_val: 'नियम-आधारित कृषि जाँच (प्रशिक्षित मॉडल नहीं)',
    ml_accuracy: 'सटीकता सत्यापित नहीं',
    ml_f1_score: 'F1 उपलब्ध नहीं',
    ml_mae: 'MAE उपलब्ध नहीं',
    ml_selected: 'चयनित:',
    ml_acres: 'एकड़',
    ml_pwp_label: 'स्थायी म्लानि बिंदु (PWP)',
    ml_fc_label: 'क्षेत्र क्षमता (FC)',
    ml_drawer_close: 'एमएल सलाहकार बंद करें',
    ml_eval_desc: 'जल संतुलन का मूल्यांकन तभी होता है जब आवश्यक सत्यापित डेटा उपलब्ध हो।',
    ml_pump_idle: '0 मिनट (पंप बंद)',
    ml_top_btn: '🤖 एमएल सिंचाई सलाहकार ↗',
    ml_db_badge: 'डेटाबेस बैकएंड',
    ml_ensemble_badge: 'नियम-आधारित सलाह',
    ml_score_title: 'स्कोर:',
    ml_tier_saturated: 'क्षेत्र क्षमता (80-100%)',
    badge_postgres_active: 'पोस्टग्रेस् सक्रिय',
    badge_sqlite_active: 'एसक्यूलाइट सक्रिय',
    badge_dual_engine: 'पोस्टग्रेस् डुअल इंजन',
    api_docs_label: 'एपीआई दस्तावेज़ (Swagger UI)',
    nav_sign_out: 'साइन आउट',

    app_title: 'सस्यम एआई',
    app_subtitle: 'टेलीमेट्री व मौसम इंजन',
    plot_label: 'खेत प्लॉट:',
    field_id: 'खेत पहचानकर्ता',
    sensor_id: 'सेंसर नोड',
    farmer: 'किसान',
    crop_stage: 'फसल व चरण',
    soil_area: 'मृदा व क्षेत्रफल',
    coordinates: 'निर्देशांक',
    quick_select_field: 'खेत प्लॉट बदलें',
    active_db_label: 'डेटाबेस बैकएंड',

    stat_moisture: 'मृदा नमी',
    stat_moisture_sub: 'अनुकूल सीमा',
    stat_temp: 'मृदा तापमान',
    stat_temp_sub: 'जड़ क्षेत्र 15 सेमी • जैविक गतिविधि',
    stat_battery: 'बैटरी सेल',
    stat_battery_sub: 'सौर चार्ज • LiFePO4',
    stat_sync: 'टेलीमेट्री सिंक',
    stat_sync_fresh: 'सक्रिय (FRESH)',
    stat_sync_stale: 'विलंबित (STALE)',
    stat_sync_sub: 'एसएलए के भीतर (< 15 मिनट) • दोहरा सिंक इंजन',

    chart_eyebrow: 'ऐतिहासिक टेलीमेट्री',
    chart_title: '7-दिवसीय मृदा नमी रुझान',
    chart_interpolate_on: 'इंटरपोलेशन: चालू',
    chart_interpolate_off: 'इंटरपोलेशन: बंद',
    chart_export_csv: 'सीएसवी निर्यात',
    chart_pump_active: 'पंप चालू',
    chart_legend_active: 'गहरा सेज: स्वचालित सिंचाई सक्रिय',
    chart_legend_standard: 'हल्का सेज: मानक सेंसर रीडिंग',
    chart_fc_target: 'लक्षित क्षेत्र क्षमता',
    chart_no_verified_data: 'सत्यापित लाइव टेलीमेट्री उपलब्ध नहीं है।',
    data_unavailable: 'उपलब्ध नहीं',

    weather_eyebrow: 'कृषि सलाह',
    weather_title: 'मौसम और वर्षा-रोक',
    weather_skip: 'सिंचाई रोकें',
    weather_proceed: 'सिंचाई जारी रखें',
    weather_reduce: 'मात्रा घटाएं',
    weather_unavailable: 'सत्यापित सलाह उपलब्ध नहीं',
    weather_rain_48h: '48 घंटे की कुल वर्षा',
    weather_savings: 'अनुमानित बचत',
    weather_threshold: 'सीमा: 5.0 मिमी',
    weather_conserved: 'संरक्षित भूजल',
    weather_forecast_5day: '5-दिवसीय मौसम पूर्वानुमान',
    weather_engine: 'ओपन-मेटियो ग्रिड इंजन',
    pump_override_active: 'पंप सक्रिय (4.5 मिमी/घं)',
    pump_override_idle: 'पंप निष्क्रिय (वाल्व बंद)',
    btn_sync_weather: 'मौसम सिंक करें',
    btn_syncing: 'सिंक हो रहा है...',

    engine_eyebrow: 'टेलीमेट्री इंजन',
    engine_title: 'लाइव डेटा अंतर्ग्रहण ऑडिट लॉग',
    filter_all: 'सभी',
    filter_accepted: 'स्वीकृत',
    filter_flagged: 'चिह्नित',
    filter_rejected: 'अस्वीकृत',
    queue_buffer: 'कतार बफर',
    queue_processed: 'संसाधित',
    queue_accepted: 'स्वीकृत',
    queue_flagged: 'चिह्नित',
    queue_rejected: 'अस्वीकृत',

    sim_eyebrow: 'परीक्षण हार्नेस',
    sim_title: 'पाइपलाइन इंजेक्टर',
    sim_sub: 'दोहरी प्रविष्टि, फ़िल्टरिंग और अलर्ट का परीक्षण करने के लिए सिंथेटिक सेंसर डेटा भेजें।',
    sim_1_title: '1. वैध रेस्ट पैकेट भेजें',
    sim_1_sub: 'मानक पेलोड: 202 स्वीकृत व दोहरी प्रविष्टि',
    sim_2_title: '2. एमक्यूटीटी नोड टिक सिमुलेट करें',
    sim_2_sub: 'टेलीमेट्री विषय पर प्रकाशित करता है',
    sim_3_title: '3. नमी स्पाइक इंजेक्ट करें (+25%)',
    sim_3_sub: 'सांख्यिकीय विचलन पहचान का परीक्षण (FLAGGED)',
    sim_4_title: '4. सीमा-बाहर त्रुटि इंजेक्ट करें',
    sim_4_sub: 'नमी 145%: अस्वीकृत और डेड-लेटर रूटिंग',
    sim_5_title: '5. दोहराव निवारण परीक्षण (Deduplication)',
    sim_5_sub: 'समान (sensorId, timestamp) कुंजी पुनः भेजता है',

    modal_register_field_title: 'नया खेत प्लॉट पंजीकृत करें',
    modal_register_field_desc: 'नया खेत, फसल असाइनमेंट और समर्पित सेंसर नोड जोड़ें।',
    modal_field_name: 'प्लॉट / खेत का नाम',
    modal_farmer_id: 'किसान स्वामी आईडी',
    modal_lat: 'अक्षांश (Latitude)',
    modal_lon: 'देशांतर (Longitude)',
    modal_crop_type: 'फसल का प्रकार',
    modal_crop_stage: 'फसल चरण (FAO-56)',
    modal_soil_type: 'मृदा प्रोफ़ाइल',
    modal_area: 'क्षेत्रफल (एकड़)',
    modal_sensor_id: 'समर्पित सेंसर आईडी',
    modal_btn_save: 'खेत सहेजें',
    modal_btn_cancel: 'रद्द करें',
    modal_creating: 'पंजीकरण हो रहा है...',

    ingest_title: 'मैनुअल व गेटवे टेलीमेट्री अंतर्ग्रहण',
    ingest_desc: 'सत्यापन, सामान्यीकरण और डेटाबेस संग्रहण का परीक्षण करने के लिए सेंसर पैकेट भेजें।',
    ingest_rest_tab: 'एकल पैकेट अंतर्ग्रहण',
    ingest_batch_tab: 'बैच सरणी अपलोड',
    ingest_sensor_label: 'सेंसर हार्डवेयर आईडी',
    ingest_field_label: 'लक्षित खेत आईडी',
    ingest_moisture_label: 'मृदा नमी (%)',
    ingest_temp_label: 'मृदा तापमान (°C)',
    ingest_battery_label: 'बैटरी स्तर (%)',
    ingest_pump_label: 'पंप स्थिति',
    ingest_submit_btn: 'डेटा पैकेट प्रसारित करें',
    ingest_submitting: 'संसाधित हो रहा है...',
    ingest_batch_placeholder: 'टेलीमेट्री ऑब्जेक्ट्स का JSON सरणी पेस्ट करें...',
    ingest_batch_submit: 'टेलीमेट्री बैच अपलोड करें',

    fleet_title: 'IoT सेंसर नोड फ्लीट',
    fleet_desc: 'सभी तैनात टेलीमेट्री नोड्स की वास्तविक समय की स्थिति, बैटरी स्वास्थ्य और सिंक ताज़गी।',
    fleet_sensor_col: 'सेंसर नोड',
    fleet_field_col: 'असाइन किया गया प्लॉट',
    fleet_model_col: 'हार्डवेयर मॉडल',
    fleet_battery_col: 'बैटरी गेज',
    fleet_last_seen_col: 'अंतिम संकेत',
    fleet_status_col: 'स्वास्थ्य स्थिति',

    logs_title: 'अंतर्ग्रहण ऑडिट लॉग व डेड-लेटर कतार',
    logs_desc: 'प्रत्येक आने वाले पैकेट को ट्रैक करें, अस्वीकृति कोड जांचें और असफल पैकेटों को पुनः संसाधित करें।',
    logs_col_id: 'पैकेट आईडी',
    logs_col_time: 'समय',
    logs_col_source: 'स्रोत',
    logs_col_sensor: 'सेंसर',
    logs_col_status: 'स्थिति',
    logs_col_code: 'कोड',
    logs_col_detail: 'सत्यापन विवरण',
    dlq_title: 'डेड-लेटर कतार (विफल पैकेट)',
    dlq_retry_btn: 'पैकेट पुनः प्रयास करें',

    rainskip_title: 'मौसम-सचेत वर्षा-रोक इंजन',
    rainskip_desc: 'मृदा सुरक्षा और जल संरक्षण के लिए फसल जल मांग के साथ 48 घंटे के वर्षा पूर्वानुमान की स्वचालित तुलना।',
    rainskip_formula_title: 'कृषि वर्षा-रोक निर्णय नियम',
    rainskip_advisory_status: 'स्वचालित सलाह स्थिति',

    action_register_field: 'खेत पंजीकृत करें',
    action_sign_in: 'साइन इन',
    action_switch_account: 'खाता बदलें',
    action_sign_out: 'साइन आउट',
    action_cancel: 'रद्द करें',
    action_save: 'परिवर्तन सहेजें',

    settings_title: 'किसान प्रोफ़ाइल व सेटिंग्स',
    settings_sub: 'अनुप्रयोग प्राथमिकताएं, प्राथमिक भाषा और टेलीमेट्री सूचनाएं प्रबंधित करें।',
    settings_lang_label: 'प्रदर्शन भाषा (Display Language)',
    settings_lang_desc: 'सभी प्रमाणित पृष्ठों के लिए पसंदीदा भाषा चुनें। संख्यात्मक मान और इकाइयाँ अपरिवर्तित रहती हैं।',
    settings_profile_title: 'प्रोफ़ाइल और खेत विवरण',
    settings_telemetry_title: 'अंतर्ग्रहण और टेलीमेट्री एसएलए',
  },

  kn: {
    auth_brand: 'ಸಸ್ಯಮ್ ಎಐ',
    auth_tagline: 'ಸ್ಮಾರ್ಟ್ ಭಾರತೀಯ ಕೃಷಿಗಾಗಿ ನಿಖರವಾದ ನೀರಾವರಿ ಮತ್ತು ಹವಾಮಾನ-ಪ್ರಜ್ಞೆಯ ಟೆಲಿಮೆಟ್ರಿ.',
    auth_desc: 'ಬೆಳೆ ನೀರಿನ ಕೊರತೆಯನ್ನು ನಿವಾರಿಸಲು ಮತ್ತು ಅಂತರ್ಜಲ ಉಳಿಸಲು ಸೂಕ್ಷ್ಮ ಹವಾಮಾನ, ಮಣ್ಣಿನ ತೇವಾಂಶ ಮತ್ತು ಮುನ್ಸೂಚನೆ ಮಾದರಿಗಳನ್ನು ನಿರಂತರವಾಗಿ ಸಂಗ್ರಹಿಸುತ್ತದೆ.',
    auth_version: 'v2.0 • ಸೆನ್ಸಾರ್ ಸೇವನೆ & ಕೃಷಿ ವ್ಯಾಪ್ತಿ ಎಂಜಿನ್',
    auth_signin_tab: 'ಸೈನ್ ಇನ್',
    auth_signup_tab: 'ಹೊಸ ಖಾತೆ ರಚಿಸಿ',
    auth_user_or_phone: 'ಬಳಕೆದಾರ ಹೆಸರು ಅಥವಾ ಮೊಬೈಲ್',
    auth_user_placeholder: 'ಉದಾ. farmer_sethu ಅಥವಾ 9876543210',
    auth_password: 'ಪಾಸ್‌ವರ್ಡ್',
    auth_password_placeholder: 'ಪಾಸ್‌ವರ್ಡ್ ನಮೂದಿಸಿ',
    auth_remember_me: 'ನನ್ನನ್ನು 30 ದಿನ ಲಾಗಿನ್ ಆಗಿರಿಸಿ',
    auth_forgot_link: 'ಪಾಸ್‌ವರ್ಡ್ ಮರೆತಿರಾ?',
    auth_signin_btn: 'ಕೃಷಿ ಟೆಲಿಮೆಟ್ರಿಗೆ ಸೈನ್ ಇನ್ ಮಾಡಿ',
    auth_signing_in: 'ದೃಢೀಕರಿಸಲಾಗುತ್ತಿದೆ...',
    auth_demo_badge: 'ತ್ವರಿತ ಡೆಮೊ ಪ್ರವೇಶ',
    auth_demo_fill: 'ಡೆಮೊ ಬಳಸಿ: farmer_sethu / DemoFarmer@123',
    auth_name: 'ಪೂರ್ಣ ಕಾನೂನು ಹೆಸರು',
    auth_name_placeholder: 'ಉದಾ. ಸೇತು ರಾಮನ್',
    auth_new_user: 'ಬಯಸಿದ ಬಳಕೆದಾರ ಹೆಸರು',
    auth_phone: 'ಮೊಬೈಲ್ ಸಂಖ್ಯೆ (10 ಅಂಕಿಗಳು)',
    auth_email: 'ಇಮೇಲ್ ವಿಳಾಸ',
    auth_new_password: 'ಪಾಸ್‌ವರ್ಡ್ (ಕನಿಷ್ಠ 8 ಅಕ್ಷರ)',
    auth_confirm_password: 'ಪಾಸ್‌ವರ್ಡ್ ದೃಢೀಕರಿಸಿ',
    auth_signup_btn: 'ಕೃಷಿ ಖಾತೆ ರಚಿಸಿ',
    auth_creating: 'ಖಾತೆ ರಚಿಸಲಾಗುತ್ತಿದೆ...',
    auth_recovery_eyebrow: 'ಪಾಸ್‌ವರ್ಡ್ ಮರುಪಡೆಯುವಿಕೆ',
    auth_recovery_title: 'ಪಾಸ್‌ವರ್ಡ್ ಮರುಹೊಂದಿಸಿ',
    auth_recovery_desc: 'ಮರುಹೊಂದಿಸುವ ಸೂಚನೆಗಳನ್ನು ಪಡೆಯಲು ನಿಮ್ಮ ನೋಂದಾಯಿತ ಬಳಕೆದಾರ ಹೆಸರು, ಮೊಬೈಲ್ ಅಥವಾ ಇಮೇಲ್ ನಮೂದಿಸಿ.',
    auth_recovery_btn: 'ಮರುಹೊಂದಿಸುವ ಸೂಚನೆ ಕಳುಹಿಸಿ',
    auth_recovery_back: 'ಸೈನ್ ಇನ್‌ಗೆ ಹಿಂತಿರುಗಿ',
    auth_logout_toast: 'ಯಶಸ್ವಿಯಾಗಿ ಸೈನ್ ಔಟ್ ಮಾಡಲಾಗಿದೆ',
    auth_switch_lang: 'ಭಾಷೆ',

    nav_dashboard: 'ಡ್ಯಾಶ್‌ಬೋರ್ಡ್',
    nav_my_fields: 'ಜಮೀನು ನೋಂದಣಿ',
    nav_soil_monitoring: 'ಮಣ್ಣಿನ ಮೇಲ್ವಿಚಾರಣೆ',
    nav_weather_forecast: 'ಹವಾಮಾನ ಮುನ್ಸೂಚನೆ',
    nav_irrigation_schedule: 'ನೀರಾವರಿ ವೇಳಾಪಟ್ಟಿ',
    nav_alerts: 'ಎಚ್ಚರಿಕೆಗಳು & ಸೂಚನೆಗಳು',
    nav_irrigation_history: 'ನೀರಾವರಿ ಇತಿಹಾಸ',
    nav_reports: 'ವರದಿಗಳು & ವಿಶ್ಲೇಷಣೆ',
    nav_ingest: 'ಡೇಟಾ ಸೇವನೆ',
    nav_fleet: 'ಸೆನ್ಸಾರ್ ಫ್ಲೀಟ್',
    nav_historical: 'ಐತಿಹಾಸಿಕ ವಿಶ್ಲೇಷಣೆ',
    nav_ingestion_logs: 'ಸೇವನೆ ಲಾಗ್‌ಗಳು & DLQ',
    nav_rainskip: 'ಮಳೆ-ಸ್ಥಗಿತ ಸಲಹೆ',
    nav_settings: 'ರೈತರ ಪ್ರೊಫೈಲ್ & ಸೆಟ್ಟಿಂಗ್‌ಗಳು',
    nav_ml_prediction: 'ಎಂಎಲ್ ನೀರಾವರಿ ಸಲಹೆಗಾರ',
    nav_ai_chat: 'ಎಐ ಕೃಷಿ ಕೋಪೈಲಟ್',
    nav_section_main: 'ಮುಖ್ಯ',
    nav_section_farm_mgmt: 'ಕೃಷಿ ನಿರ್ವಹಣೆ',
    nav_section_monitoring: 'ಮೇಲ್ವಿಚಾರಣೆ',
    nav_section_smart_irrigation: 'ಸ್ಮಾರ್ಟ್ ನೀರಾವರಿ',
    nav_section_account: 'ಖಾತೆ',
    nav_today_schedule: 'ಇಂದಿನ ವೇಳಾಪಟ್ಟಿ',
    nav_crop_info: 'ಬೆಳೆ ಮಾಹಿತಿ',
    nav_sensor_management: 'ಸೆನ್ಸರ್ ನಿರ್ವಹಣೆ',
    nav_sensor_history: 'ಸೆನ್ಸರ್ ಇತಿಹಾಸ',
    nav_alerts_push: 'ಎಚ್ಚರಿಕೆಗಳು ಮತ್ತು ಪುಶ್',
    nav_irrigation_management: 'ನೀರಾವರಿ ನಿರ್ವಹಣೆ',
    nav_farmer_profile: 'ರೈತ ಪ್ರೊಫೈಲ್',
    nav_language_settings: 'ಭಾಷಾ ಸೆಟ್ಟಿಂಗ್‌ಗಳು',
    nav_logout: 'ಲಾಗ್ ಔಟ್',
    sched_title: 'ಇಂದಿನ ವೇಳಾಪಟ್ಟಿ',
    sched_subtitle: 'ನಿಮ್ಮ ದೈನಂದಿನ ಕೃಷಿ ಕೆಲಸಗಳನ್ನು ಒಂದೇ ವೇಳಾಪಟ್ಟಿಯಲ್ಲಿ ಯೋಜಿಸಿ ಮತ್ತು ಟ್ರ್ಯಾಕ್ ಮಾಡಿ.',
    sched_add_task: 'ಕೆಲಸ ಸೇರಿಸಿ',
    sched_edit_task: 'ಕೆಲಸ ತಿದ್ದುಪಡಿ ಮಾಡಿ',
    sched_total_tasks: 'ಒಟ್ಟು ಕೆಲಸಗಳು',
    sched_completed_tasks: 'ಪೂರ್ಣಗೊಂಡ ಕೆಲಸಗಳು',
    sched_pending_tasks: 'ಬಾಕಿ ಇರುವ ಕೆಲಸಗಳು',
    sched_planned_hours: 'ಯೋಜಿತ ಕೆಲಸದ ಗಂಟೆಗಳು',
    sched_empty_title: 'ಈ ದಿನಕ್ಕೆ ಯಾವುದೇ ಕೃಷಿ ಕೆಲಸಗಳಿಲ್ಲ',
    sched_empty_desc: 'ತಪಾಸಣೆ, ನೀರಾವರಿ, ಬಿತ್ತನೆ ಅಥವಾ ಕ್ಷೇತ್ರ ಕಾರ್ಯವನ್ನು ಸೇರಿಸಲು "ಕೆಲಸ ಸೇರಿಸಿ" ಒತ್ತಿರಿ.',
    sched_free_time: 'ವಿರಾಮ ಸಮಯ',
    sched_task_name: 'ಕೆಲಸದ ಹೆಸರು',
    sched_task_desc: 'ವಿವರಣೆ (ಐಚ್ಛಿಕ)',
    sched_select_field: 'ಫಾರ್ಮ್ / ಹೊಲ',
    sched_all_fields: 'ಸಾಮಾನ್ಯ / ಎಲ್ಲಾ ಹೊಲಗಳು',
    sched_date: 'ಕೆಲಸದ ದಿನಾಂಕ',
    sched_start_time: 'ಪ್ರಾರಂಭ ಸಮಯ',
    sched_end_time: 'ಮುಕ್ತಾಯ ಸಮಯ',
    sched_duration_mins: 'ಅವಧಿ (ನಿಮಿಷಗಳು)',
    sched_mode_end_time: 'ಮುಕ್ತಾಯ ಸಮಯ ನೀಡಿ',
    sched_mode_duration: 'ಅವಧಿ ನೀಡಿ',
    sched_overnight: 'ಕೆಲಸವು ಮಧ್ಯರಾತ್ರಿ ನಂತರವೂ ಮುಂದುವರಿಯುತ್ತದೆ',
    sched_category: 'ಕೆಲಸದ ವರ್ಗ',
    sched_notes: 'ಟಿಪ್ಪಣಿಗಳು (ಐಚ್ಛಿಕ)',
    sched_save_task: 'ಕೆಲಸ ಉಳಿಸಿ',
    sched_update_task: 'ಕೆಲಸ ನವೀಕರಿಸಿ',
    sched_cancel: 'ರದ್ದುಮಾಡಿ',
    sched_mark_done: 'ಪೂರ್ಣಗೊಳಿಸಿ',
    sched_mark_pending: 'ಮತ್ತೆ ತೆರೆಯಿರಿ',
    sched_edit: 'ತಿದ್ದುಪಡಿ',
    sched_delete: 'ಅಳಿಸಿ',
    sched_completed_badge: 'ಪೂರ್ಣಗೊಂಡಿದೆ',
    sched_pending_badge: 'ಬಾಕಿ ಇದೆ',
    sched_conflict_confirm: 'ಓವರ್‌ಲ್ಯಾಪ್ ಆದರೂ ಉಳಿಸಿ',
    sched_cat_field_inspection: 'ಹೊಲ ಪರಿಶೀಲನೆ',
    sched_cat_irrigation: 'ನೀರಾವರಿ',
    sched_cat_sowing: 'ಬಿತ್ತನೆ',
    sched_cat_fertilizer: 'ಗೊಬ್ಬರ ಹಾಕುವುದು',
    sched_cat_spraying: 'ಸಿಂಪಡಣೆ',
    sched_cat_weeding: 'ಕಳೆ ತೆಗೆಯುವುದು',
    sched_cat_harvesting: 'ಕೊಯ್ಲು',
    sched_cat_crop_monitoring: 'ಬೆಳೆ ಮೇಲ್ವಿಚಾರಣೆ',
    sched_cat_other: 'ಇತರೆ',
    chat_new_chat: '+ ಹೊಸ ಚಾಟ್',
    chat_save_chat: '💾 ಚಾಟ್ ಉಳಿಸಿ',
    chat_saved_chats: '📁 ಉಳಿಸಿದ ಚಾಟ್‌ಗಳು',
    chat_saved_success: 'ಚಾಟ್ ಸಂಭಾಷಣೆಯನ್ನು ಯಶಸ್ವಿಯಾಗಿ ಉಳಿಸಲಾಗಿದೆ!',
    chat_drawer_title: 'ಸಸ್ಯಮ್ ಎಐ ಕೃಷಿ ಕೋಪೈಲಟ್',
    chat_drawer_subtitle: 'ಸರ್ವಂ ಎಐ ಇಂಡಿಕ್ ಎಲ್‌ಎಲ್‌ಎಂ • ನಿಖರ ನೀರಾವರಿ ಸಹಾಯಕ',
    ml_title: 'ಕೃಷಿ ನೀರಾವರಿ ಸಲಹೆ',
    ml_subtitle: 'ನಿಯಮಾಧಾರಿತ ಮಾರ್ಗದರ್ಶನವು ತಾಜಾ, ಪರಿಶೀಲಿತ ಸೆನ್ಸರ್ ಮತ್ತು ಹವಾಮಾನ ಡೇಟಾವನ್ನು ಬಳಸುತ್ತದೆ. ಇದು ಸಲಹೆ ಮಾತ್ರ; ಮಾದರಿ ನಿಖರತೆಯ ಯಾವುದೇ ದಾವೆ ಇಲ್ಲ.',
    ml_field_select_label: 'ಕೃಷಿ ಜಮೀನು / ಪ್ಲಾಟ್ ಆಯ್ಕೆಮಾಡಿ',
    ml_moisture_input_label: 'ಮಣ್ಣಿನ ತೇವಾಂಶ ಶೇಕಡಾವಾರು (% VWC) ನಮೂದಿಸಿ',
    ml_btn_predict: 'ಎಂಎಲ್ ನೀರಾವರಿ ವಿಶ್ಲೇಷಣೆ ನಡೆಸಿ',
    ml_predicting: 'ವಿಶ್ಲೇಷಿಸಲಾಗುತ್ತಿದೆ...',
    ml_use_sensor: '⚡ ಲೈವ್ ಸಂವೇದಕ ತೇವಾಂಶ ತುಂಬಿಸಿ',
    ml_result_level: 'ಶಿಫಾರಸು ಮಾಡಿದ ನೀರಾವರಿ ಮಟ್ಟ',
    ml_result_depth: 'ನೀಡಬೇಕಾದ ನೀರಿನ ಆಳ',
    ml_result_volume: 'ಒಟ್ಟು ನೀರಿನ ಪ್ರಮಾಣ',
    ml_result_duration: 'ಪಂಪ್ ಚಾಲನಾ ಸಮಯ',
    ml_reason_title: 'ವೈಜ್ಞಾನಿಕ ವಿವರಣೆ ಮತ್ತು ಸ್ಕೋರ್ ವಿಶ್ಲೇಷಣೆ',
    ml_score_label: 'ಲಭ್ಯವಿರುವ ನೀರಿನ ಸಾಮರ್ಥ್ಯ (AWC) ಸ್ಕೋರ್',
    ml_deficit_label: 'ಕ್ಷೇತ್ರ ಸಾಮರ್ಥ್ಯಕ್ಕೆ ತೇವಾಂಶದ ಕೊರತೆ',
    ml_reason_soil_title: '1. ಮಣ್ಣಿನ ತೇವಾಂಶ ಸಮತೋಲನ ವಿಶ್ಲೇಷಣೆ',
    ml_reason_crop_title: '2. ಬೆಳೆಯ ಶಾರೀರಿಕ ನೀರಿನ ಬೇಡಿಕೆ',
    ml_reason_weather_title: '3. 48-ಗಂಟೆಗಳ ಹವಾಮಾನ ಮುನ್ಸೂಚನೆಯ ಪ್ರಭಾವ',
    ml_reason_action_title: '4. ಶಿಫಾರಸು ಮಾಡಿದ ಕ್ರಮ ಮತ್ತು ಪ್ರಮಾಣ ಸಮರ್ಥನೆ',
    ml_fao_engine: 'ಎಫ್‌ಎಒ-56 ನೀರಾವರಿ ಎಂಜಿನ್',
    ml_model_certainty: 'ವಿಶ್ವಾಸಾರ್ಹತೆ: ಪರಿಶೀಲಿಸಲಾಗಿಲ್ಲ',
    ml_water_depth_sub: 'ಅಗತ್ಯವಿರುವ ನಿವ್ವಳ ನೀರಾವರಿ ಆಳ',
    ml_volume_sub: '{area} ಎಕರೆ ಕೃಷಿ ಪ್ರದೇಶದ ಆಧಾರದ ಮೇಲೆ',
    ml_duration_sub: 'ಮಾಲೀಕರು ಅಳೆಯುವ ಹರಿವಿನ ಪ್ರಮಾಣವನ್ನು ಹೊಂದಿಸಬೇಕು',
    ml_deficit_sub: '(ಕ್ಷೇತ್ರ ಸಾಮರ್ಥ್ಯ FC ತಲುಪಲು {deficit}% ತೇವಾಂಶದ ಕೊರತೆ)',
    ml_tier_stress: 'ಅಧಿಕ ನೀರಿನ ಕೊರತೆ / ಒತ್ತಡ',
    ml_tier_depletion: 'ಮಧ್ಯಮ ಪ್ರಮಾಣದ ಕೊರತೆ',
    ml_tier_optimal: 'ಸೂಕ್ತ ತೇವಾಂಶ ವಲಯ',
    ml_action_irrigate_full: 'ಪೂರ್ಣ ನೀರಾವರಿ ಅಗತ್ಯವಿದೆ — ಬೇರಿನ ವಲಯ ಒಣಗಿದೆ',
    ml_action_reduce_dose: 'ಕಡಿಮೆ ಪ್ರಮಾಣದ ನೀರಾವರಿ — ಮಳೆಯಿಂದ ಭಾಗಶಃ ಹೊಂದಾಣಿಕೆ',
    ml_action_hold_optimal: 'ಸೂಕ್ತ ತೇವಾಂಶ — ನೀರುಣಿಸುವ ಅಗತ್ಯವಿಲ್ಲ',
    ml_action_skip_rain: 'ಮಳೆ ಉಳಿತಾಯ ಸಕ್ರಿಯ — ಗಮನಾರ್ಹ ಮಳೆಯ ಮುನ್ಸೂಚನೆ',
    ml_architecture_label: 'ಮಾದರಿ ವಿನ್ಯಾಸ:',
    ml_architecture_val: 'ನಿಯಮಾಧಾರಿತ ಕೃಷಿ ಪರಿಶೀಲನೆಗಳು (ತರಬೇತಿ ಪಡೆದ ಮಾದರಿ ಅಲ್ಲ)',
    ml_accuracy: 'ನಿಖರತೆ ಪರಿಶೀಲಿಸಲಾಗಿಲ್ಲ',
    ml_f1_score: 'F1 ಲಭ್ಯವಿಲ್ಲ',
    ml_mae: 'MAE ಲಭ್ಯವಿಲ್ಲ',
    ml_selected: 'ಆಯ್ಕೆಮಾಡಲಾಗಿದೆ:',
    ml_acres: 'ಎಕರೆ',
    ml_pwp_label: 'ಶಾಶ್ವತ ಬಾಡುವ ಬಿಂದು (PWP)',
    ml_fc_label: 'ಕ್ಷೇತ್ರ ಸಾಮರ್ಥ್ಯ (FC)',
    ml_drawer_close: 'ಎಂಎಲ್ ಸಲಹೆಗಾರ ಮುಚ್ಚಿ',
    ml_eval_desc: 'ಅಗತ್ಯ ಪರಿಶೀಲಿತ ಡೇಟಾ ಲಭ್ಯವಿದ್ದಾಗ ಮಾತ್ರ ನೀರಿನ ಸಮತೋಲನವನ್ನು ಮೌಲ್ಯಮಾಪನ ಮಾಡುತ್ತದೆ.',
    ml_pump_idle: '0 ನಿಮಿಷ (ಪಂಪ್ ಸ್ಥಗಿತ)',
    ml_top_btn: '🤖 ಎಂಎಲ್ ನೀರಾವರಿ ಸಲಹೆಗಾರ ↗',
    ml_db_badge: 'ಡೇಟಾಬೇಸ್ ಬ್ಯಾಕೆಂಡ್',
    ml_ensemble_badge: 'ನಿಯಮಾಧಾರಿತ ಸಲಹೆ',
    ml_score_title: 'ಸ್ಕೋರ್:',
    ml_tier_saturated: 'ಪೂರ್ಣ ಸಾಮರ್ಥ್ಯ (80-100%)',
    badge_postgres_active: 'ಪೋಸ್ಟ್‌ಗ್ರೆಸ್‌ ಸಕ್ರಿಯ',
    badge_sqlite_active: 'ಸ್ಕ್ಯೂಲೈಟ್ ಸಕ್ರಿಯ',
    badge_dual_engine: 'ಪೋಸ್ಟ್‌ಗ್ರೆಸ್‌ ಡ್ಯುಯಲ್ ಎಂಜಿನ್',
    api_docs_label: 'ಎಪಿಐ ದಾಖಲೆಗಳು (Swagger UI)',
    nav_sign_out: 'ಸೈನ್ ಔಟ್',

    app_title: 'ಸಸ್ಯಮ್ ಎಐ',
    app_subtitle: 'ಟೆಲಿಮೆಟ್ರಿ & ಹವಾಮಾನ ಎಂಜಿನ್',
    plot_label: 'ಜಮೀನು:',
    field_id: 'ಜಮೀನಿನ ಗುರುತು',
    sensor_id: 'ಸೆನ್ಸಾರ್ ನೋಡ್',
    farmer: 'ರೈತ',
    crop_stage: 'ಬೆಳೆ ಮತ್ತು ಹಂತ',
    soil_area: 'ಮಣ್ಣು ಮತ್ತು ವಿಸ್ತೀರ್ಣ',
    coordinates: 'ನಿರ್ದೇಶಾಂಕಗಳು',
    quick_select_field: 'ಜಮೀನು ಬದಲಾಯಿಸಿ',
    active_db_label: 'ಡೇಟಾಬೇಸ್ ಬ್ಯಾಕೆಂಡ್',

    stat_moisture: 'ಮಣ್ಣಿನ ತೇವಾಂಶ',
    stat_moisture_sub: 'ಅನುಕೂಲಕರ ಮಿತಿ',
    stat_temp: 'ಮಣ್ಣಿನ ತಾಪಮಾನ',
    stat_temp_sub: 'ಬೇರಿನ ವಲಯ 15cm • ಜೈವಿಕ ಚಟುವಟಿಕೆ',
    stat_battery: 'ಬ್ಯಾಟರಿ ಕೋಶ',
    stat_battery_sub: 'ಸೌರ ಚಾರ್ಜ್ • LiFePO4',
    stat_sync: 'ಟೆಲಿಮೆಟ್ರಿ ಸಿಂಕ್',
    stat_sync_fresh: 'ತಾಜಾ (FRESH)',
    stat_sync_stale: 'ವಿಳಂಬ (STALE)',
    stat_sync_sub: 'SLA ಒಳಗೆ (< 15 ನಿಮಿಷ) • ದ್ವಿಮುಖ ಸಿಂಕ್ ಎಂಜಿನ್',

    chart_eyebrow: 'ಐತಿಹಾಸಿಕ ಟೆಲಿಮೆಟ್ರಿ',
    chart_title: '7 ದಿನಗಳ ಮಣ್ಣಿನ ತೇವಾಂಶ ಪ್ರವೃತ್ತಿ',
    chart_interpolate_on: 'ಇಂಟರ್ಪೋಲೇಷನ್: ಚಾಲು',
    chart_interpolate_off: 'ಇಂಟರ್ಪೋಲೇಷನ್: ಆಫ್',
    chart_export_csv: 'CSV ರಫ್ತು',
    chart_pump_active: 'ಪಂಪ್ ಚಾಲು',
    chart_legend_active: 'ಗಾಢ ಸೇಜ್: ಸ್ವಯಂಚಾಲಿತ ನೀರಾವರಿ ಸಕ್ರಿಯ',
    chart_legend_standard: 'ತಿಳಿ ಸೇಜ್: ಪ್ರಮಾಣಿತ ಸೆನ್ಸಾರ್ ಮಾಹಿತಿ',
    chart_fc_target: 'ನಿಗದಿತ ಜಮೀನಿನ ಸಾಮರ್ಥ್ಯ',
    chart_no_verified_data: 'ಪರಿಶೀಲಿತ ಲೈವ್ ಟೆಲಿಮೆಟ್ರಿ ಲಭ್ಯವಿಲ್ಲ.',
    data_unavailable: 'ಲಭ್ಯವಿಲ್ಲ',

    weather_eyebrow: 'ಕೃಷಿ ಸಲಹೆ',
    weather_title: 'ಹವಾಮಾನ ಮತ್ತು ಮಳೆ-ಸ್ಥಗಿತ',
    weather_skip: 'ನೀರಾವರಿ ನಿಲ್ಲಿಸಿ',
    weather_proceed: 'ನೀರಾವರಿ ಮುಂದುವರಿಸಿ',
    weather_reduce: 'ಪ್ರಮಾಣ ಇಳಿಸಿ',
    weather_unavailable: 'ಪರಿಶೀಲಿತ ಸಲಹೆ ಲಭ್ಯವಿಲ್ಲ',
    weather_rain_48h: '48 ಗಂಟೆಗಳ ಒಟ್ಟು ಮಳೆ',
    weather_savings: 'ಅಂದಾಜು ಉಳಿತಾಯ',
    weather_threshold: 'ಮಿತಿ: 5.0 mm',
    weather_conserved: 'ಉಳಿಸಿದ ಅಂತರ್ಜಲ',
    weather_forecast_5day: '5 ದಿನಗಳ ಹವಾಮಾನ ಮುನ್ಸೂಚನೆ',
    weather_engine: 'ಓಪನ್-ಮೆಟಿಯೊ ಗ್ರಿಡ್ ಎಂಜಿನ್',
    pump_override_active: 'ಪಂಪ್ ಸಕ್ರಿಯ (4.5 mm/h)',
    pump_override_idle: 'ಪಂಪ್ ನಿಷ್ಕ್ರಿಯ (ವಾಲ್ವ್ ಮುಚ್ಚಲಾಗಿದೆ)',
    btn_sync_weather: 'ಹವಾಮಾನ ಸಿಂಕ್',
    btn_syncing: 'ಸಿಂಕ್ ಆಗುತ್ತಿದೆ...',

    engine_eyebrow: 'ಟೆಲಿಮೆಟ್ರಿ ಎಂಜಿನ್',
    engine_title: 'ಲೈವ್ ಡೇಟಾ ಸೇವನೆ ಆಡಿಟ್ ಲಾಗ್',
    filter_all: 'ಎಲ್ಲವೂ',
    filter_accepted: 'ಸ್ವೀಕರಿಸಲಾಗಿದೆ',
    filter_flagged: 'ಗುರುತಿಸಲಾಗಿದೆ',
    filter_rejected: 'ತಿರಸ್ಕರಿಸಲಾಗಿದೆ',
    queue_buffer: 'ಕ್ಯೂ ಬಫರ್',
    queue_processed: 'ಸಂಸ್ಕರಿಸಲಾಗಿದೆ',
    queue_accepted: 'ಸ್ವೀಕರಿಸಲಾಗಿದೆ',
    queue_flagged: 'ಗುರುತಿಸಲಾಗಿದೆ',
    queue_rejected: 'ತಿರಸ್ಕರಿಸಲಾಗಿದೆ',

    sim_eyebrow: 'ಪರೀಕ್ಷಾ ಹಾರ್ನೆಸ್',
    sim_title: 'ಪೈಪ್‌ಲೈನ್ ಇಂಜೆಕ್ಟರ್',
    sim_sub: 'ದ್ವಿಮುಖ ಬರವಣಿಗೆ ಮತ್ತು ಎಚ್ಚರಿಕೆಗಳನ್ನು ಪರೀಕ್ಷಿಸಲು ಸಂಶ್ಲೇಷಿತ ಡೇಟಾ ಕಳುಹಿಸಿ.',
    sim_1_title: '1. ಮಾನ್ಯ REST ಪ್ಯಾಕೆಟ್ ಕಳುಹಿಸಿ',
    sim_1_sub: 'ಪ್ರಮಾಣಿತ ಪೇಲೋಡ್: 202 ಸ್ವೀಕೃತ & ದ್ವಿಮುಖ ಬರವಣಿಗೆ',
    sim_2_title: '2. MQTT ನೋಡ್ ಟಿಕ್ ಸಿಮ್ಯುಲೇಟ್ ಮಾಡಿ',
    sim_2_sub: 'ಟೆಲಿಮೆಟ್ರಿ ವಿಷಯಕ್ಕೆ ಪ್ರಕಟಿಸುತ್ತದೆ',
    sim_3_title: '3. ತೇವಾಂಶ ಸ್ಪೈಕ್ ಇಂಜೆಕ್ಟ್ ಮಾಡಿ (+25%)',
    sim_3_sub: 'ಸಾಂಖ್ಯಿಕ ಹೊರಗುಳಿಯುವಿಕೆ ಪತ್ತೆ ಪರೀಕ್ಷೆ (FLAGGED)',
    sim_4_title: '4. ಮಿತಿಮೀರಿದ ದೋಷ ಇಂಜೆಕ್ಟ್ ಮಾಡಿ',
    sim_4_sub: 'ತೇವಾಂಶ 145%: ತಿರಸ್ಕೃತ ಮತ್ತು ಡೆಡ್-ಲೆಟರ್ ರೂಟಿಂಗ್',
    sim_5_title: '5. ನಕಲು ತಡೆಗಟ್ಟುವಿಕೆ ಪರೀಕ್ಷೆ (Deduplication)',
    sim_5_sub: 'ಅದೇ (sensorId, timestamp) ಕೀಲಿಯನ್ನು ಮರುಕಳುಹಿಸುತ್ತದೆ',

    modal_register_field_title: 'ಹೊಸ ಜಮೀನು ನೋಂದಾಯಿಸಿ',
    modal_register_field_desc: 'ಹೊಸ ಜಮೀನಿನ ಗಡಿ, ಬೆಳೆ ಹಂಚಿಕೆ ಮತ್ತು ಮೀಸಲಾದ ಸೆನ್ಸಾರ್ ನೋಡ್ ಸೇರಿಸಿ.',
    modal_field_name: 'ಪ್ಲಾಟ್ / ಜಮೀನಿನ ಹೆಸರು',
    modal_farmer_id: 'ರೈತರ ಮಾಲೀಕತ್ವ ID',
    modal_lat: 'ಅಕ್ಷಾಂಶ (Latitude)',
    modal_lon: 'ರೇಖಾಂಶ (Longitude)',
    modal_crop_type: 'ಬೆಳೆಯ ವಿಧ',
    modal_crop_stage: 'ಬೆಳೆಯ ಹಂತ (FAO-56)',
    modal_soil_type: 'ಮಣ್ಣಿನ ವಿಧ',
    modal_area: 'ವಿಸ್ತೀರ್ಣ (ಎಕರೆ)',
    modal_sensor_id: 'ಮೀಸಲಾದ ಸೆನ್ಸಾರ್ ID',
    modal_btn_save: 'ಜಮೀನು ಉಳಿಸಿ',
    modal_btn_cancel: 'ರದ್ದುಮಾಡಿ',
    modal_creating: 'ನೋಂದಾಯಿಸಲಾಗುತ್ತಿದೆ...',

    ingest_title: 'ಹಸ್ತಚಾಲಿತ & ಗೇಟ್‌ವೇ ಟೆಲಿಮೆಟ್ರಿ ಸೇವನೆ',
    ingest_desc: 'ಮೌಲ್ಯೀಕರಣ, ಸಾಮಾನ್ಯೀಕರಣ ಮತ್ತು ಡೇಟಾಬೇಸ್ ಸಂಗ್ರಹಣೆಯನ್ನು ಪರೀಕ್ಷಿಸಲು ಸೆನ್ಸಾರ್ ಪ್ಯಾಕೆಟ್‌ಗಳನ್ನು ಸಲ್ಲಿಸಿ.',
    ingest_rest_tab: 'ಏಕ ಪ್ಯಾಕೆಟ್ ಸೇವನೆ',
    ingest_batch_tab: 'ಬ್ಯಾಚ್ ಅರೇ ಅಪ್‌ಲೋಡ್',
    ingest_sensor_label: 'ಸೆನ್ಸಾರ್ ಹಾರ್ಡ್‌ವೇರ್ ID',
    ingest_field_label: 'ಗುರಿ ಜಮೀನಿನ ID',
    ingest_moisture_label: 'ಮಣ್ಣಿನ ತೇವಾಂಶ (%)',
    ingest_temp_label: 'ಮಣ್ಣಿನ ತಾಪಮಾನ (°C)',
    ingest_battery_label: 'ಬ್ಯಾಟರಿ ಮಟ್ಟ (%)',
    ingest_pump_label: 'ಪಂಪ್ ಸ್ಥಿತಿ',
    ingest_submit_btn: 'ಡೇಟಾ ಪ್ಯಾಕೆಟ್ ರವಾನಿಸಿ',
    ingest_submitting: 'ಸಂಸ್ಕರಿಸಲಾಗುತ್ತಿದೆ...',
    ingest_batch_placeholder: 'ಟೆಲಿಮೆಟ್ರಿ JSON ಶ್ರೇಣಿಯನ್ನು ಅಂಟಿಸಿ...',
    ingest_batch_submit: 'ಟೆಲಿಮೆಟ್ರಿ ಬ್ಯಾಚ್ ಅಪ್‌ಲೋಡ್ ಮಾಡಿ',

    fleet_title: 'IoT ಸೆನ್ಸಾರ್ ನೋಡ್ ಫ್ಲೀಟ್',
    fleet_desc: 'ಎಲ್ಲಾ ಜಮೀನುಗಳಲ್ಲಿನ ಸೆನ್ಸಾರ್ ನೋಡ್‌ಗಳ ನೈಜ ಸಮಯದ ಆರೋಗ್ಯ, ಬ್ಯಾಟರಿ ಮತ್ತು ಸಿಂಕ್ ಸ್ಥಿತಿ.',
    fleet_sensor_col: 'ಸೆನ್ಸಾರ್ ನೋಡ್',
    fleet_field_col: 'ನಿಯೋಜಿತ ಜಮೀನು',
    fleet_model_col: 'ಹಾರ್ಡ್‌ವೇರ್ ಮಾದರಿ',
    fleet_battery_col: 'ಬ್ಯಾಟರಿ ಮಾಪಕ',
    fleet_last_seen_col: 'ಕೊನೆಯ ಸಂಕೇತ',
    fleet_status_col: 'ಆರೋಗ್ಯ ಸ್ಥಿತಿ',

    logs_title: 'ಡೇಟಾ ಸೇವನೆ ಆಡಿಟ್ ಲಾಗ್‌ಗಳು & ಡೆಡ್-ಲೆಟರ್ ಕ್ಯೂ',
    logs_desc: 'ಪ್ರತಿಯೊಂದು ಒಳಬರುವ ಪ್ಯಾಕೆಟ್ ಅನ್ನು ಪರಿಶೀಲಿಸಿ, ತಿರಸ್ಕೃತ ಕೋಡ್‌ಗಳನ್ನು ನೋಡಿ ಮತ್ತು ವಿಫಲ ಪ್ಯಾಕೆಟ್‌ಗಳನ್ನು ಮರುಸಂಸ್ಕರಿಸಿ.',
    logs_col_id: 'ಪ್ಯಾಕೆಟ್ ID',
    logs_col_time: 'ಸಮಯ',
    logs_col_source: 'ಮೂಲ',
    logs_col_sensor: 'ಸೆನ್ಸಾರ್',
    logs_col_status: 'ಸ್ಥಿತಿ',
    logs_col_code: 'ಕೋಡ್',
    logs_col_detail: 'ಮೌಲ್ಯೀಕರಣ ವಿವರ',
    dlq_title: 'ಡೆಡ್-ಲೆಟರ್ ಕ್ಯೂ (ವಿಫಲ ಪ್ಯಾಕೆಟ್‌ಗಳು)',
    dlq_retry_btn: 'ಮರುಪ್ರಯತ್ನಿಸಿ',

    rainskip_title: 'ಹವಾಮಾನ-ಪ್ರಜ್ಞೆಯ ಮಳೆ-ಸ್ಥಗಿತ ಎಂಜಿನ್',
    rainskip_desc: 'ಮಣ್ಣಿನ ರಕ್ಷಣೆ ಮತ್ತು ನೀರನ್ನು ಉಳಿಸಲು ಬೆಳೆಯ ನೀರಿನ ಅಗತ್ಯಕ್ಕೆ 48 ಗಂಟೆಗಳ ಮಳೆಯ ಮುನ್ಸೂಚನೆಯ ಸ್ವಯಂಚಾಲಿತ ಹೋಲಿಕೆ.',
    rainskip_formula_title: 'ಕೃಷಿ ಮಳೆ-ಸ್ಥಗಿತ ನಿರ್ಧಾರ ಸೂತ್ರ',
    rainskip_advisory_status: 'ಸ್ವಯಂಚಾಲಿತ ಸಲಹಾ ಸ್ಥಿತಿ',

    action_register_field: 'ಜಮೀನು ನೋಂದಾಯಿಸಿ',
    action_sign_in: 'ಸೈನ್ ಇನ್',
    action_switch_account: 'ಖಾತೆ ಬದಲಾಯಿಸಿ',
    action_sign_out: 'ಸೈನ್ ಔಟ್',
    action_cancel: 'ರದ್ದುಮಾಡಿ',
    action_save: 'ಬದಲಾವಣೆ ಉಳಿಸಿ',

    settings_title: 'ರೈತರ ಪ್ರೊಫೈಲ್ & ಸೆಟ್ಟಿಂಗ್‌ಗಳು',
    settings_sub: 'ಅಪ್ಲಿಕೇಶನ್ ಆದ್ಯತೆಗಳು, ಪ್ರಮುಖ ಭಾಷೆ ಮತ್ತು ಟೆಲಿಮೆಟ್ರಿ ಸೂಚನೆಗಳನ್ನು ಕಾನ್ಫಿಗರ್ ಮಾಡಿ.',
    settings_lang_label: 'ಪ್ರದರ್ಶನ ಭಾಷೆ (Display Language)',
    settings_lang_desc: 'ಎಲ್ಲಾ ಪುಟಗಳಿಗೆ ಆದ್ಯತೆಯ ಭಾಷೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ. ಸಂಖ್ಯೆಗಳು ಮತ್ತು ಮಾಪನಗಳು ಹಾಗೆಯೇ ಇರುತ್ತವೆ.',
    settings_profile_title: 'ಪ್ರೊಫೈಲ್ ಮತ್ತು ಜಮೀನಿನ ವಿವರಗಳು',
    settings_telemetry_title: 'ಡೇಟಾ ಸೇವನೆ ಮತ್ತು ಟೆಲಿಮೆಟ್ರಿ SLA ಗಳು',
  },
};

// Crop translations dictionary
export const CROP_TRANSLATIONS: Record<string, Record<Language, string>> = {
  Sugarcane: { en: 'Sugarcane', hi: 'गन्ना', kn: 'ಕಬ್ಬು' },
  Cotton: { en: 'Cotton', hi: 'कपास', kn: 'ಹತ್ತಿ' },
  Paddy: { en: 'Paddy / Rice', hi: 'धान / चावल', kn: 'ಭತ್ತ / ಅಕ್ಕಿ' },
  Rice: { en: 'Paddy / Rice', hi: 'धान / चावल', kn: 'ಭತ್ತ / ಅಕ್ಕಿ' },
  Wheat: { en: 'Wheat', hi: 'गेहूं', kn: 'ಗೋಧಿ' },
  Maize: { en: 'Maize', hi: 'मक्का', kn: 'ಮೆಕ್ಕೆಜೋಳ' },
  Groundnut: { en: 'Groundnut', hi: 'मूंगफली', kn: 'ಕಡಲೆಕಾಯಿ' },
  Soybean: { en: 'Soybean', hi: 'सोयाबीन', kn: 'ಸೋಯಾಬೀನ್' },
  Tomato: { en: 'Tomato', hi: 'टमाटर', kn: 'ಟೊಮೆಟೊ' },
  Onion: { en: 'Onion', hi: 'प्याज', kn: 'ಈರುಳ್ಳಿ' },
  Potato: { en: 'Potato', hi: 'आलू', kn: 'ಆಲೂಗಡ್ಡೆ' },
};

// Crop Stage translations dictionary
export const STAGE_TRANSLATIONS: Record<string, Record<Language, string>> = {
  Initial: { en: 'Initial (Germination)', hi: 'प्रारंभिक (अंकुरण)', kn: 'ಆರಂಭಿಕ (ಮೊಳಕೆ)' },
  Development: { en: 'Vegetative Development', hi: 'वानस्पतिक विकास', kn: 'ಬೆಳವಣಿಗೆ' },
  'Mid-season': { en: 'Mid-season (Peak Growth)', hi: 'मध्य-मौसम (शिखर वृद्धि)', kn: 'ಮಧ್ಯ-ಋತು (ಗರಿಷ್ಠ ಬೆಳವಣಿಗೆ)' },
  'Late-season': { en: 'Late-season (Maturation)', hi: 'उत्तर-मौसम (परिपक्वता)', kn: 'ಅಂತ್ಯ-ಋತು (ಮಾಗುವಿಕೆ)' },
  Harvest: { en: 'Harvest Stage', hi: 'कटाई चरण', kn: 'ಕೊಯ್ಲು ಹಂತ' },
};

// Soil Type translations dictionary
export const SOIL_TRANSLATIONS: Record<string, Record<Language, string>> = {
  'Black Soil': { en: 'Black Soil (Heavy Clay)', hi: 'काली मिट्टी (भारी चिकनी)', kn: 'ಕಪ್ಪು ಮಣ್ಣು (ಜಿಡ್ಡಿನ ಮಣ್ಣು)' },
  'Sandy Loam': { en: 'Sandy Loam', hi: 'बलुई दोमट', kn: 'ಮರಳು ಮಿಶ್ರಿತ ಗೋಡು' },
  'Loamy': { en: 'Alluvial Loam', hi: 'जलोढ़ दोमट', kn: 'ಮೆಕ್ಕಲು ಮಣ್ಣು' },
  'Clay Loam': { en: 'Clay Loam', hi: 'चिकनी दोमट', kn: 'ಜೇಡಿ ಗೋಡು ಮಣ್ಣು' },
  'Clay': { en: 'Dense Clay', hi: 'सघन चिकनी मिट्टी', kn: 'ದಟ್ಟ ಜೇಡಿಮಣ್ಣು' },
  'Sandy': { en: 'Sandy Soil', hi: 'बलुई मिट्टी', kn: 'ಮರಳು ಮಣ್ಣು' },
};

// Status translations
export const STATUS_TRANSLATIONS: Record<string, Record<Language, string>> = {
  FRESH: { en: 'FRESH', hi: 'सक्रिय (ताज़ा)', kn: 'ತಾಜಾ' },
  STALE: { en: 'STALE', hi: 'विलंबित', kn: 'ವಿಳಂಬ' },
  ONLINE: { en: 'ONLINE', hi: 'ऑनलाइन', kn: 'ಆನ್‌ಲೈನ್' },
  OFFLINE: { en: 'OFFLINE', hi: 'ऑफलाइन', kn: 'ಆಫ್‌ಲೈನ್' },
  OPTIMAL: { en: 'OPTIMAL', hi: 'अनुकूल', kn: 'ಅತ್ಯುತ್ತಮ' },
  SATURATED: { en: 'SATURATED', hi: 'संतृप्त', kn: 'ತೃಪ್ತಗೊಂಡ' },
  DRY: { en: 'DRY (STRESS)', hi: 'शुष्क (तनाव)', kn: 'ಒಣಗಿದ (ಒತ್ತಡ)' },
  ON: { en: 'ACTIVE (PUMP ON)', hi: 'सक्रिय (पंप चालू)', kn: 'ಸಕ್ರಿಯ (ಪಂಪ್ ಚಾಲು)' },
  OFF: { en: 'IDLE (OFF)', hi: 'निष्क्रिय (बंद)', kn: 'ನಿಷ್ಕ್ರಿಯ (ಆಫ್)' },
};

// Helper translation functions
export function translateCrop(crop: string, lang: Language): string {
  if (CROP_TRANSLATIONS[crop]?.[lang]) return CROP_TRANSLATIONS[crop][lang];
  return crop;
}

export function translateStage(stage: string, lang: Language): string {
  if (STAGE_TRANSLATIONS[stage]?.[lang]) return STAGE_TRANSLATIONS[stage][lang];
  return stage;
}

export function translateSoil(soil: string, lang: Language): string {
  if (SOIL_TRANSLATIONS[soil]?.[lang]) return SOIL_TRANSLATIONS[soil][lang];
  return soil;
}

export function translateStatus(status: string, lang: Language): string {
  const upper = (status || '').toUpperCase();
  if (STATUS_TRANSLATIONS[upper]?.[lang]) return STATUS_TRANSLATIONS[upper][lang];
  return status;
}

export function translateFieldName(name: string, lang: Language): string {
  if (!name) return '';
  if (lang === 'en') return name;

  const PLOT_NAMES: Record<string, { hi: string; kn: string }> = {
    'Plot Alpha': { hi: 'प्लॉट अल्फा', kn: 'ಪ್ಲಾಟ್ ಆಲ್ಫಾ' },
    'Plot Beta': { hi: 'प्लॉट बीटा', kn: 'ಪ್ಲಾಟ್ ಬೀಟಾ' },
    'Plot Gamma': { hi: 'प्लॉट गामा', kn: 'ಪ್ಲಾಟ್ ಗಾಮಾ' },
    'Plot North': { hi: 'उत्तरी प्लॉट', kn: 'ಉತ್ತರ ಪ್ಲಾಟ್' },
    'Plot South': { hi: 'दक्षिणी प्लॉट', kn: 'ದಕ್ಷಿಣ ಪ್ಲಾಟ್' },
    'Plot East': { hi: 'पूर्वी प्लॉट', kn: 'ಪೂರ್ವ ಪ್ಲಾಟ್' },
    'Plot West': { hi: 'पश्चिमी प्लॉट', kn: 'ಪಶ್ಚಿಮ ಪ್ಲಾಟ್' },
  };

  let translated = name;
  for (const [key, trans] of Object.entries(PLOT_NAMES)) {
    if (translated.includes(key)) {
      translated = translated.replace(key, trans[lang]);
    }
  }

  // Also replace crop names in parentheses or after dash
  for (const [cropKey, cropObj] of Object.entries(CROP_TRANSLATIONS)) {
    if (translated.includes(cropKey)) {
      translated = translated.replace(cropKey, cropObj[lang]);
    }
  }

  return translated;
}

export function translateAction(action: string, lang: Language): string {
  const map: Record<string, { en: string; hi: string; kn: string }> = {
    IRRIGATE_FULL: { en: 'IRRIGATE_FULL', hi: 'पूर्ण सिंचाई', kn: 'ಪೂರ್ಣ ನೀರಾವರಿ' },
    REDUCE_DOSE: { en: 'REDUCE_DOSE', hi: 'घटी खुराक', kn: 'ಕಡಿಮೆ ಪ್ರಮಾಣ' },
    HOLD_OPTIMAL: { en: 'HOLD_OPTIMAL', hi: 'इष्टतम नमी', kn: 'ಸೂಕ್ತ ತೇವಾಂಶ' },
    SKIP_RAIN: { en: 'SKIP_RAIN', hi: 'वर्षा बचाव', kn: 'ಮಳೆ ಉಳಿತಾಯ' },
  };
  return map[action]?.[lang] || action;
}

export interface LocalizedPredictionResult {
  actionLabel: string;
  pumpDurationFormatted: string;
  soilAnalysis: string;
  cropDemand: string;
  weatherImpact: string;
  actionJustification: string;
  summary: string;
}

export function getLocalizedPredictionReasoning(
  pred: MLPredictionOutput | null,
  lang: Language
): LocalizedPredictionResult {
  const unavailable = lang === 'hi'
    ? '???????? ???? ?????? ???? ???'
    : lang === 'kn'
    ? '???????? ???? ?????????.'
    : 'Verified data is unavailable.';

  if (!pred?.success) {
    return {
      actionLabel: unavailable,
      pumpDurationFormatted: unavailable,
      soilAnalysis: unavailable,
      cropDemand: unavailable,
      weatherImpact: unavailable,
      actionJustification: unavailable,
      summary: unavailable,
    };
  }

  const actionLabels: Record<string, { en: string; hi: string; kn: string }> = {
    IRRIGATE_FULL: {
      en: 'Irrigation is indicated by the soil-water threshold',
      hi: '????-?? ???? ?? ?????? ?????? ?? ???????? ??',
      kn: '?????? ????? ????? ?????? ??????? ?????????',
    },
    REDUCE_DOSE: {
      en: 'A reduced dose is indicated after forecast rain credit',
      hi: '????? ?? ?????? ?? ????? ?? ?????? ?? ???? ??',
      kn: '???? ??????????? ???????? ????? ????? ?????? ???????????',
    },
    SKIP_RAIN: {
      en: 'Delay irrigation because verified rain is forecast',
      hi: '???????? ????? ??????????? ?? ???? ?????? ?????',
      kn: '???????? ??? ?????????? ???? ??????? ???????',
    },
    HOLD_OPTIMAL: {
      en: 'Soil-water threshold has not been reached',
      hi: '????-?? ???? ??? ???? ?????? ??',
      kn: '?????? ????? ????????? ????? ????????',
    },
  };

  const field = pred.field;
  const weather = pred.weatherSummary;
  const actionLabel = actionLabels[pred.action]?.[lang] || pred.actionLabel;
  const pumpDurationFormatted = pred.recommendedPumpDurationMin === null
    ? (lang === 'hi'
      ? '???? ?? ??? ?????? ?? ????????? ???? ??'
      : lang === 'kn'
      ? '??????? ???? ?????? ?????? ??????????'
      : 'Owner-measured pump flow rate is not configured')
    : pred.pumpDurationFormatted;
  const soilAnalysis = lang === 'hi'
    ? `??????? ???? ??? ${pred.inputMoisturePct.toFixed(1)}% VWC ??? ?????? ?? ?????? ????? ${pred.awcScorePct}% ??; FC ${field.fieldCapacityPct.toFixed(1)}% ?? PWP ${field.wiltingPointPct.toFixed(1)}% ???`
    : lang === 'kn'
    ? `???????? ?????? ?????? ${pred.inputMoisturePct.toFixed(1)}% VWC. ????????? ????? ???????? ?????? ${pred.awcScorePct}%; FC ${field.fieldCapacityPct.toFixed(1)}% ????? PWP ${field.wiltingPointPct.toFixed(1)}%.`
    : `Current soil moisture is ${pred.inputMoisturePct.toFixed(1)}% VWC. Available-water score is ${pred.awcScorePct}%; FC is ${field.fieldCapacityPct.toFixed(1)}% and PWP is ${field.wiltingPointPct.toFixed(1)}%.`;
  const cropDemand = weather.etcMmDay === null
    ? (lang === 'hi' ? '???????? ???? ?? ??? ?? ????? ?? ???? ?????? ???? ??.' : lang === 'kn' ? '???????? ?????????? ??????? ???? ????? ?????? ?????????.' : 'Crop water demand is unavailable without verified weather inputs.')
    : (lang === 'hi'
      ? `???????? ??? ????????????? ${weather.etcMmDay.toFixed(2)} ????/??? ???`
      : lang === 'kn'
      ? `?????? ???? ??????????? ${weather.etcMmDay.toFixed(2)} ????/???.`
      : `Estimated crop evapotranspiration is ${weather.etcMmDay.toFixed(2)} mm/day.`);
  const weatherImpact = pred.reasoning.weatherImpact;
  const actionJustification = pred.reasoning.actionJustification;
  const summary = lang === 'hi'
    ? `${actionLabel}: ${pred.recommendedWaterMm} ???? (${pred.recommendedVolumeLiters.toLocaleString()} ????). ??? ???: ${pumpDurationFormatted}.`
    : lang === 'kn'
    ? `${actionLabel}: ${pred.recommendedWaterMm} ???? (${pred.recommendedVolumeLiters.toLocaleString()} ?????). ???? ????: ${pumpDurationFormatted}.`
    : `${actionLabel}: ${pred.recommendedWaterMm} mm (${pred.recommendedVolumeLiters.toLocaleString()} L). Pump runtime: ${pumpDurationFormatted}.`;

  return { actionLabel, pumpDurationFormatted, soilAnalysis, cropDemand, weatherImpact, actionJustification, summary };
}
