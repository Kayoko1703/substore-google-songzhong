# Sub-Store Google 送中检测

批量检测订阅里的全部节点，只查 Google。送中的节点，名字最后加 `送中`。

检测方法：用每个节点请求 `https://www.youtube.com/premium`，返回页含 `www.google.cn` 或 `GL=CN/HK` 即送中。

## 用法

Sub-Store 打开订阅，在节点操作里加脚本操作，填：

```
https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong.js
```

App 版（Surge / Loon / Egern）和 Node.js 版共用这一个链接，自动识别。

## 参数

链接后面加 `#参数`，可不加：

```
https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong.js#concurrency=5&timeout=8000&retries=1&suffix=送中
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `concurrency` | `5` | 并发数 |
| `timeout` | `8000` | 超时（毫秒） |
| `retries` | `1` | 重试次数 |
| `retry_delay` | `1000` | 重试延时（毫秒） |
| `suffix` | `送中` | 追加的后缀 |
| `check_google` | `true` | YouTube 拿不到地区时，是否补查 google.com |
| `cache` | `false` | Node.js 版才有，是否用缓存 |
| `http_meta_host` / `http_meta_port` / `http_meta_protocol` / `http_meta_authorization` | `127.0.0.1:9876` / `http` | Node.js 版 HTTP META 地址 |
| `http_meta_start_delay` | `3000` | Node.js 版 HTTP META 启动等待（毫秒） |
| `http_meta_proxy_timeout` | `10000` | Node.js 版每个节点耗时预算（毫秒） |

MIT License
