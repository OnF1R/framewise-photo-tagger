# ComfyUI workflow

Положите сюда workflow, экспортированный из ComfyUI в **API format**, например
`autotagger.api.json`. Обычный UI-workflow с координатами узлов не подходит.

В `.env` укажите:

- `COMFYUI_INPUT_NODE_ID` — node ID узла загрузки изображения;
- `COMFYUI_INPUT_FIELD` — обычно `image`;
- `COMFYUI_OUTPUT_NODE_ID` — terminal/output node, возвращающий UI-данные;
- `COMFYUI_OUTPUT_POINTER` — JSON Pointer внутри результата узла, например `/tags`;
- `COMFYUI_OUTPUT_PARSER` — `comma`, `newline`, `identity` или `json-array`.
- `COMFYUI_UPLOAD_TIMEOUT_MS` — отдельный лимит передачи большого input-файла;
  весь upload, prompt и polling также ограничены общим `COMFYUI_JOB_TIMEOUT_MS`.

У ComfyUI нет универсального поля с тегами. Если выбранный tagger передаёт
`STRING` только следующему внутреннему узлу, добавьте terminal node, который
возвращает текст в UI output. Иначе `/history/{prompt_id}` не сможет отдать его
приложению.

Для `WD14Tagger|pysssss` типичная настройка — output node самого tagger-а,
pointer `/tags`, parser `comma`.
