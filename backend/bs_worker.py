# -*- coding: utf-8 -*-
"""baostock 常驻工作进程（供行情终端取「任意历史日」的 5 分钟 K 线）
用法：node 侧 spawn 后通过 stdin 逐行发 JSON，stdout 逐行收 JSON。
  请求：{"id":1,"code":"sh.600000","date":"2024-03-22"}
  返回：{"id":1,"ok":true,"rows":[["09:35",o,h,l,c,vol,amt],...]}
要点：
  1. 只登录一次，进程常驻 —— baostock 单次 query 约 50ms，但每次 login 要 2s+；
  2. fd1 重定向到 stderr，JSON 走独立保存的管道句柄 —— baostock 的 "login success!"
     等打印若混进 stdout 会破坏协议；
  3. 查询异常不退出进程，返回 ok:false 让上层决定；
  4. 会话老化自愈：baostock 长连接闲置一段时间后会静默失效（查询返回空行、
     error_code 仍为 0），因此闲置超过 10 分钟先重新 login；查询报错也重登重试一次。
"""
import os
import sys
import json
import time
import baostock as bs

_json_fd = os.dup(1)      # 真正的 stdout（Node 读的那根管道）
os.dup2(2, 1)             # fd1→stderr：之后所有 print 只进 stderr

_session_at = time.time()  # 上次确认可用的时刻


def emit(obj):
    os.write(_json_fd, (json.dumps(obj, ensure_ascii=False) + "\n").encode('utf-8'))


def relogin():
    global _session_at
    try:
        lg = bs.login()
        if lg.error_code == '0':
            _session_at = time.time()
            return True
    except Exception:
        pass
    return False


def query(rid, code, day):
    """单次查询；会话老化/报错时重登一次再试。"""
    global _session_at
    # 闲置超过 10 分钟：先重登，避免 baostock 静默失效返回空行
    if time.time() - _session_at > 600:
        relogin()
    try:
        rs = bs.query_history_k_data_plus(
            code, "date,time,open,high,low,close,volume,amount",
            start_date=day, end_date=day, frequency="5", adjustflag="3")
        rows = []
        while rs.next():
            rows.append(rs.get_row_data())
        if rs.error_code == '0' and rows:
            _session_at = time.time()
            emit({"id": rid, "ok": True, "rows": rows, "msg": rs.error_msg})
            return
        # 报错或空结果：重登一次再试（空结果也可能是会话失效，重登成本低）
        if not relogin():
            emit({"id": rid, "ok": False, "rows": [], "msg": rs.error_msg or 'relogin failed'})
            return
        rs = bs.query_history_k_data_plus(
            code, "date,time,open,high,low,close,volume,amount",
            start_date=day, end_date=day, frequency="5", adjustflag="3")
        rows = []
        while rs.next():
            rows.append(rs.get_row_data())
        if rs.error_code == '0':
            _session_at = time.time()
        emit({"id": rid, "ok": rs.error_code == '0', "rows": rows, "msg": rs.error_msg})
    except Exception as e:
        emit({"id": rid, "ok": False, "rows": [], "msg": str(e)})


def main():
    try:
        lg = bs.login()
        emit({"ready": lg.error_code == '0', "msg": lg.error_msg})
    except Exception as e:
        emit({"ready": False, "msg": str(e)})
        return
    _session_at = time.time()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        if req.get('cmd') == 'quit':
            break
        query(req.get('id'), req.get('code'), req.get('date'))

    try:
        bs.logout()
    except Exception:
        pass


if __name__ == '__main__':
    main()
