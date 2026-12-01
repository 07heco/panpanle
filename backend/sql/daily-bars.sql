CREATE TABLE securities (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '证券主键，自增',
    market ENUM('SH', 'SZ', 'BJ') NOT NULL COMMENT '证券市场（SH 上海、SZ 深圳、BJ 北京）',
    code CHAR(6) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT '六位证券代码，保留前导零',
    name VARCHAR(80) NOT NULL COMMENT '证券名称，导入时缺少名称则使用证券代码',
    industry_name VARCHAR(80) DEFAULT NULL COMMENT '所属行业，缺少行业资料时为 NULL',
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '证券资料最后更新时间',
    PRIMARY KEY (id),
    UNIQUE KEY securities_market_code (market, code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='证券资料，按市场和证券代码唯一标识';

CREATE TABLE daily_bars (
    security_id INT UNSIGNED NOT NULL COMMENT '证券 ID，关联 securities.id',
    trade_date DATE NOT NULL COMMENT '交易日期',
    adjustment ENUM('raw', 'qfq', 'unknown') NOT NULL COMMENT '复权口径（raw 不复权、qfq 前复权、unknown 未知）',
    open_price DECIMAL(12, 4) NOT NULL COMMENT '开盘价（元），按本条日线复权口径',
    high_price DECIMAL(12, 4) NOT NULL COMMENT '最高价（元），按本条日线复权口径',
    low_price DECIMAL(12, 4) NOT NULL COMMENT '最低价（元），按本条日线复权口径',
    close_price DECIMAL(12, 4) NOT NULL COMMENT '收盘价（元），按本条日线复权口径',
    volume DOUBLE NOT NULL COMMENT '成交量（手）',
    change_pct DECIMAL(10, 4) DEFAULT NULL COMMENT '涨跌幅（%），相对同复权口径下的上一条收盘价，无有效基准时为 NULL',
    amount DECIMAL(24, 2) DEFAULT NULL COMMENT '实际成交额（元），缺少数据时为 NULL',
    turnover_pct DECIMAL(10, 4) DEFAULT NULL COMMENT '换手率（%），缺少数据时为 NULL',
    total_market_cap DECIMAL(24, 2) DEFAULT NULL COMMENT '总市值（元），缺少数据时为 NULL',
    source VARCHAR(32) NOT NULL COMMENT '日线数据来源标识',
    PRIMARY KEY (security_id, adjustment, trade_date),
    KEY daily_bars_by_date (trade_date, adjustment),
    CONSTRAINT daily_bars_security_fk FOREIGN KEY (security_id) REFERENCES securities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='证券历史日线行情，按证券、复权口径和交易日期记录';
