-- ============================================================================
-- V2 清库重建脚本
--
-- ⚠️ 警告：本脚本会清空全部 V2 表（产线配置、设备、事件、真实遥测、
--          产量推算、告警、模型版本/结果、回放状态），不会动 V1 的任何表。
--          只在需要从零重来 V2 时使用；重建后需重新执行数据入库脚本。
--
-- 用法：docker exec -i sftwin-db psql -U sf -d smartfactory -f /database/reset_v2.sql
-- ============================================================================

SET TIME ZONE 'UTC';

TRUNCATE TABLE
    v2_ml_results,
    v2_model_versions,
    v2_alarms,
    v2_production_output,
    v2_device_telemetry,
    v2_line_events,
    v2_line_devices,
    v2_line_config,
    v2_replay_state
RESTART IDENTITY CASCADE;

\i /database/schema_v2.sql
\i /database/seed_v2.sql
