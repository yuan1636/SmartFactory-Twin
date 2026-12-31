-- ============================================================================
-- SmartFactory Twin V2 表结构（规格 docs/spec_v2.md v1.0）
--
-- 只建表，不删表（全部 IF NOT EXISTS），重复执行安全。
-- 与 V1 的 schema.sql 并存：旧表、旧数据保持只读，不改、不删。
-- 用法：docker exec -i sftwin-db psql -U sf -d smartfactory -f /database/schema_v2.sql
-- ============================================================================

SET TIME ZONE 'UTC';

-- TimescaleDB 扩展（第 4 阶段已装；重复创建无害）
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- ---------------------------------------------------------------------------
-- 1) 线配置（只有一行 LINE-01）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v2_line_config (
    line_id        VARCHAR(16)   PRIMARY KEY,
    name           VARCHAR(64)   NOT NULL,
    speed_factor   DOUBLE PRECISION NOT NULL DEFAULT 1.0
                   CHECK (speed_factor BETWEEN 0.5 AND 2.0),
    updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 2) 线体设备（工位按 position 串行；辅助设备 position 为 NULL）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v2_line_devices (
    device_id              VARCHAR(16)  PRIMARY KEY,
    device_type            VARCHAR(8)   NOT NULL
                           CHECK (device_type IN ('CNC','ROB','INSP','CONV','AIR','PUMP')),
    position               INTEGER      CHECK (position IS NULL OR position >= 0),
    is_aux                 BOOLEAN      NOT NULL DEFAULT FALSE,
    nominal_cycle_seconds  DOUBLE PRECISION
                           CHECK (nominal_cycle_seconds IS NULL OR nominal_cycle_seconds > 0),
    enabled                BOOLEAN      NOT NULL DEFAULT TRUE,
    added_at               TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT ck_v2_device_shape CHECK (
        (is_aux  AND position IS NULL     AND nominal_cycle_seconds IS NULL)
        OR
        (NOT is_aux AND position IS NOT NULL AND nominal_cycle_seconds IS NOT NULL)
    )
);
-- 工位顺序唯一（辅助设备不占序）
CREATE UNIQUE INDEX IF NOT EXISTS uq_v2_line_station_position
    ON v2_line_devices (position) WHERE NOT is_aux;
-- 同类辅助设备只留一台（AIR-01 / PUMP-01）
CREATE UNIQUE INDEX IF NOT EXISTS uq_v2_line_aux_type
    ON v2_line_devices (device_type) WHERE is_aux;
CREATE INDEX IF NOT EXISTS idx_v2_line_devices_type ON v2_line_devices (device_type);

-- ---------------------------------------------------------------------------
-- 3) 线路变更审计（增设备 / 删设备 / 调速）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v2_line_events (
    id          BIGSERIAL    PRIMARY KEY,
    ts          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    event_type  VARCHAR(24)  NOT NULL,
    payload     JSONB        NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_v2_line_events_ts ON v2_line_events (ts DESC);

-- ---------------------------------------------------------------------------
-- 4) 设备遥测（真实数据回放；TimescaleDB hypertable，1 天一块）
--    四指标允许 NULL：数据集没有该通道就如实留空，不拿随机数补齐。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v2_device_telemetry (
    device_id       VARCHAR(16)      NOT NULL,
    ts              TIMESTAMPTZ      NOT NULL,
    temperature     DOUBLE PRECISION,
    vibration       DOUBLE PRECISION,
    current         DOUBLE PRECISION,
    speed           DOUBLE PRECISION,
    running_status  VARCHAR(16)      NOT NULL DEFAULT 'RUNNING'
                    CHECK (running_status IN ('RUNNING','IDLE','STOPPED')),
    dataset         VARCHAR(24)      NOT NULL,
    is_anomaly      BOOLEAN,
    extra           JSONB            NOT NULL DEFAULT '{}'::jsonb,
    -- 主键含分区列 ts，满足 hypertable 对唯一索引的要求
    PRIMARY KEY (device_id, ts)
);
SELECT create_hypertable(
         'v2_device_telemetry',
         'ts',
         chunk_time_interval => INTERVAL '1 day',
         if_not_exists       => true
       );
CREATE INDEX IF NOT EXISTS idx_v2_telemetry_ts ON v2_device_telemetry (ts DESC);

-- ---------------------------------------------------------------------------
-- 5) 产量模型推算结果（§2.4：配置变化后的产量是模型推算，不是实测）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v2_production_output (
    id                BIGSERIAL    PRIMARY KEY,
    ts                TIMESTAMPTZ  NOT NULL,
    piece_delta       INTEGER      NOT NULL DEFAULT 0,
    qualified_delta   INTEGER      NOT NULL DEFAULT 0,
    pace_per_hour     DOUBLE PRECISION NOT NULL DEFAULT 0,
    speed_factor      DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    bottleneck_device VARCHAR(16),
    source            VARCHAR(16)  NOT NULL DEFAULT 'model'
                      CHECK (source IN ('model','dataset')),
    CONSTRAINT uq_v2_output_ts UNIQUE (ts)
);
CREATE INDEX IF NOT EXISTS idx_v2_output_ts ON v2_production_output (ts DESC);

-- ---------------------------------------------------------------------------
-- 6) V2 告警（与 V1 alarms 隔离）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v2_alarms (
    id            BIGSERIAL    PRIMARY KEY,
    device_id     VARCHAR(16)  NOT NULL,
    alarm_type    VARCHAR(32)  NOT NULL,
    level         VARCHAR(16)  NOT NULL DEFAULT 'WARN'
                  CHECK (level IN ('INFO','WARN','CRITICAL')),
    message       TEXT         NOT NULL,
    detected_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    resolved_at   TIMESTAMPTZ,
    dataset       VARCHAR(24)
);
CREATE INDEX IF NOT EXISTS idx_v2_alarms_open
    ON v2_alarms (device_id, alarm_type) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_v2_alarms_time ON v2_alarms (detected_at DESC);

-- ---------------------------------------------------------------------------
-- 7) 模型版本与推理结果（预测 / 异常 / RUL 三类任务）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v2_model_versions (
    model_id       VARCHAR(64)  PRIMARY KEY,
    task           VARCHAR(16)  NOT NULL CHECK (task IN ('forecast','anomaly','rul')),
    name           VARCHAR(64)  NOT NULL,
    version        VARCHAR(16)  NOT NULL,
    metrics        JSONB        NOT NULL DEFAULT '{}'::jsonb,
    artifact_path  TEXT,
    trained_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    active         BOOLEAN      NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS v2_ml_results (
    id          BIGSERIAL    PRIMARY KEY,
    model_id    VARCHAR(64)  NOT NULL,
    task        VARCHAR(16)  NOT NULL CHECK (task IN ('forecast','anomaly','rul')),
    device_id   VARCHAR(16)  NOT NULL,
    ts          TIMESTAMPTZ  NOT NULL,
    payload     JSONB        NOT NULL,
    CONSTRAINT uq_v2_ml_results UNIQUE (model_id, task, device_id, ts)
);
CREATE INDEX IF NOT EXISTS idx_v2_ml_results_lookup
    ON v2_ml_results (task, device_id, ts DESC);

-- ---------------------------------------------------------------------------
-- 8) 回放控制状态（单行）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v2_replay_state (
    id                SMALLINT     PRIMARY KEY CHECK (id = 1),
    dataset           VARCHAR(24),
    cursor_ts         TIMESTAMPTZ,
    playing           BOOLEAN      NOT NULL DEFAULT FALSE,
    speed_multiplier  DOUBLE PRECISION NOT NULL DEFAULT 1.0
                      CHECK (speed_multiplier IN (1, 4, 16)),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT now()
);

COMMENT ON TABLE  v2_line_devices       IS 'V2 单线设备清单：生产工位按 position 串行，辅助设备 is_aux=true';
COMMENT ON TABLE  v2_device_telemetry   IS '真实数据集回放时序（SKAB / NASA Milling / PHM2012），四指标未覆盖的通道为 NULL';
COMMENT ON COLUMN v2_device_telemetry.is_anomaly IS '数据集的真实异常标签；无标签的数据集为 NULL';
COMMENT ON TABLE  v2_production_output  IS '产量/节拍模型推算（source=model），不得当成实测产量';
