# Konnyaku

Windows 11 用的翻譯小工具，支援中文、英文、日文。名字取自「翻譯蒟蒻」。

[下載最新版](https://github.com/maou-shonen/konnyaku/releases/latest)

- 在任何地方選取文字，按 **Ctrl+C+C** 翻譯
- 按 **Ctrl+Alt+C** 框選畫面，認出圖片裡的文字再翻譯
- 可以朗讀原文和譯文，日文會附上羅馬字讀音
- 有新版時會提示，按一下就更新

預設用 Google 翻譯，也可以填自己的 DeepL 或 AI 金鑰。文字會送到所選的翻譯服務；朗讀和日文讀音一律使用 Google，所以改用 DeepL 或 AI 時，這些文字也會送到 Google；圖片認字在自己的電腦上執行，只有按「AI 看圖」才會把圖片傳出去。金鑰存在 Windows 認證管理員裡。

Google 翻譯、朗讀和讀音用的是非官方介面，隨時可能失效或限制用量。

## 自己編譯

需要 [mise](https://mise.jdx.dev) 和 Visual Studio Build Tools（C++）。

```powershell
mise install
mise run test
mise run dev    # 開發版，可以和安裝版並存，改了程式會立刻更新
mise run build
```

安裝檔會在 `src-tauri/target/release/bundle/nsis`。下載頁的安裝檔由 [GitHub Actions](.github/workflows/build.yml) 從版本標籤編譯並簽章。

## 授權

[MIT](LICENSE)。圖片認字使用 [oar-ocr](https://github.com/GreatV/oar-ocr) 和 PaddleOCR 的 PP-OCRv6 模型，模型在第一次使用時另外下載。
