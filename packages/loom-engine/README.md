# myChat preset engine

纯 Python 标准库的预设引擎：宏求值 + 确定性装配。

安装包名为 `mychat-engine`，保留 `loom_engine` 导入名与现有命令兼容。

```bash
python -m loom_engine.calibrate path/to/preset.json --seed 42 \
    --baseline path/to/baseline.messages.seed42.json
```

`calibrate` 只报数字和 hash，不知道任何期望值——基线数字只存在于 tests 里。
`--messages` 逐条打印装配结果，`--out` 落盘。`python -m loom_engine.cli` 是同义词。

```python
from loom_engine import assemble_from_st
result = assemble_from_st(preset_json, history=[], seed=42)
result.messages      # [{role, content, sources}]，已按同角色合并
result.counts()      # emitted / skipped / empty / history
result.flat_text()   # 单框 system 字符串；"system chars" 就是它的长度
result.payload(name) # seed=42 基线被哈希的那个 JSON body
```

语义要点：

- 宏优先级：**内置 > macros > vars > unknown**；带参数的裸宏不回落
- **不做 `\{{` 转义**：反斜杠原样保留，宏照常展开
- 输出一律 **LF**（代码强制，不靠 .gitattributes），hash 跨平台一致
- `DEFAULT_SEED_VARS` 为空：ST 预设没有 vars 字段，基线是零注入产物；`--var` 才会注入

测试不依赖 pytest（无夹具、纯 assert，可直接 `python tests/test_baseline.py`）：

```bash
python -m pytest packages/loom-engine     # 环境装好 pytest 之后
python packages/loom-engine/tests/test_baseline.py
```
