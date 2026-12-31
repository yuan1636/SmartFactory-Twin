-- ============================================================================
-- SmartFactory Twin V2 种子数据（规格 docs/spec_v2.md §2.1）
--
-- 初始流水线 LINE-01：6 个生产工位 + 2 台辅助设备
-- 全部 ON CONFLICT DO NOTHING，可重复执行。
-- ============================================================================

SET TIME ZONE 'UTC';

INSERT INTO v2_line_config (line_id, name, speed_factor) VALUES
    ('LINE-01', '一号柔性流水线', 1.0)
ON CONFLICT (line_id) DO NOTHING;

INSERT INTO v2_line_devices
    (device_id, device_type, position, is_aux, nominal_cycle_seconds) VALUES
    ('CONV-01', 'CONV', 0, FALSE, 10),
    ('CNC-01',  'CNC',  1, FALSE, 90),
    ('CNC-02',  'CNC',  2, FALSE, 110),
    ('ROB-01',  'ROB',  3, FALSE, 25),
    ('INSP-01', 'INSP', 4, FALSE, 45),
    ('CONV-02', 'CONV', 5, FALSE, 10),
    ('AIR-01',  'AIR',  NULL, TRUE, NULL),
    ('PUMP-01', 'PUMP', NULL, TRUE, NULL)
ON CONFLICT (device_id) DO NOTHING;

-- 回放状态只有一行，初始未指定数据集、暂停
INSERT INTO v2_replay_state (id, dataset, cursor_ts, playing, speed_multiplier) VALUES
    (1, NULL, NULL, FALSE, 1.0)
ON CONFLICT (id) DO NOTHING;
