/* 语音密钥模板 —— 复制成 asr-key.js 后填入自己的密钥。
   真实的 asr-key.js 已在 .gitignore 里，不会被提交。

   cp www/js/asr-key.example.js www/js/asr-key.js
   然后把下面两行换成自己的（百度智能云 → 语音技术 → 短语音识别 → 创建应用）。 */
window.FG_ASR_KEY = {
  ak: '填你的 API Key',
  sk: '填你的 Secret Key'
};
