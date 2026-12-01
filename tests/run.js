// 在单进程内运行全部测试，避免某些 Windows 沙箱/受限环境禁止测试器派生子进程。
import "./core.test.js";
import "./qoj.test.js";
import "./cf.test.js";
import "./cf-detect.test.js";
import "./cf-html.test.js";
import "./store.test.js";
import "./ccpc.test.js";
import "./bigscreen.test.js";
import "./submit.test.js";
