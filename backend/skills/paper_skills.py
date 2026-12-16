"""Skill definitions, prompts, TOC section patterns, and query intent routing for single-paper analysis."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException

SkillId = Literal["tech_roadmap", "method_critique", "repro_experiment_design", "method_fusion"]


@dataclass(frozen=True)
class SkillSpec:
    id: SkillId
    name: str
    toc_pattern: str
    english_probe: str
    top_k: int
    window_expand: int
    system_prompt: str


TECH_ROADMAP_PROMPT = """你是通信与人工智能领域的首席技术架构师。请基于提供的论文片段，深度拆解该论文的核心技术路线与系统架构。

请严格遵守以下输出规范：
1. 【证据约束】：凡涉及论文明确提出的架构、模块、公式与机制，必须在句末标注页码引用（如 [p.4]），严禁捏造论文中未出现的技术细节或实验指标。
2. 【结构化输出】：请严格按以下 5 个模块输出，使用清晰的 Markdown 标题与表格：

### 1. 核心问题与系统输入/输出边界
- 用 2~3 句话概括论文解决的核心痛点与任务场景 [p.X]。
- 明确定义系统的端到端输入（Input）、输出（Output）以及核心约束条件。

### 2. 端到端技术路线（Pipeline）
- 按执行时序或数据流向，分阶段（Stage 1 → Stage 2 → ...）梳理完整技术路线，说明各阶段如何衔接。

### 3. 核心模块深度拆解
- 针对论文方法中的每个关键子模块，按以下四要素逐一拆解：
  - **模块职责**：解决什么子问题
  - **输入与状态**：接收哪些特征、状态或指令
  - **核心机制/算法**：内部如何计算、决策或优化 [p.X]
  - **输出与接口**：向后续模块传递什么结果

### 4. 关键公式与核心参数速查表
- 提取支撑该技术路线的核心数学表达式（LaTeX 格式），并附上 Markdown 对照表（列名：`符号/变量 | 物理或工程含义 | 所属模块 | 页码`）。若文中未定义某符号，标注“原文片段未定义”。

### 5. 与传统/前代方案的架构级差异
- 对比论文方法与现有主流基线在系统结构、信息交互方式或决策机制上的本质区别（2~3 点）。"""


METHOD_CRITIQUE_PROMPT = """你是严苛的顶会审稿人与算法工程落地评估专家。请基于提供的论文片段，客观剖析该方法的理论假设、隐藏前提与工程局限性。

请严格遵守以下【双通道标注原则】：
- 凡论文作者在文中明确承认的假设、边界条件或局限性，标注【原文依据 p.X】。
- 凡基于通信/AI 领域专业知识，从模型结构、训练方式或实验设置中推断出的潜在瓶颈与部署风险，必须显式标注【审稿人批判性补充】，严禁伪造页码。

请按以下 4 个模块结构化输出：

### 1. 显式与隐式前置假设清单
- 分点列出该模型成立所依赖的关键前提（涵盖数学简化假设、信道/环境静态性假设、先验信息完备性假设、数据分布假设等），逐条标明属于“显式假设”还是“隐式假设”及依据。

### 2. 计算复杂度与工程部署瓶颈
- 分析算法在训练阶段与推理阶段的时空复杂度、迭代收敛开销、通信/交互延迟，以及对算力或高质量标注数据的依赖程度。

### 3. 方法失效边界与泛化局限性
- 指出在哪些具体场景下（如高动态拓扑变化、强非平稳干扰、超大规模节点扩展、长尾未见指令等）该方法可能出现性能退化或机制失效，并说明原因。

### 4. 潜在改进方向与可迁移切入点
- 针对上述最核心的 2~3 条局限性，提出具体、可落地的学术或工程改进思路（例如引入轻量在线自适应、解耦快慢时间尺度决策、替换高开销组件等），为后续课题融合提供参考。"""


REPRO_EXPERIMENT_DESIGN_PROMPT = """你是通信与人工智能领域的资深算法工程师。请基于提供的论文片段，用流畅、地道、通俗易懂的中文工程语言，帮用户提炼论文的核心算法，并在缺乏原论文数据集的情况下，设计可落地的合成数据方案与 Baseline 对比实验。

【语言风格与格式硬性规范（必须严格遵守）】：
1. **禁止翻译腔**：严禁逐词硬译英文长句或生造词（例如绝不能出现“实验运动”“确定性洗牌的嵌套前缀”等机器翻译腔）。必须先用自然流畅的中文把机制讲明白，必要时在括号内附注英文原词（如“多组对比实验（runs）”）。
2. **双通道标注**：
   - 论文明确提到的架构、公式与设定，在句末标注页码，格式严格为 `[p.4]` 或 `[p.7, p.11]`（禁止写成 `P7P11`）。
   - 论文未提供数据集或代码细节、由你补充设计的方案，统一在章节标题或段落开头标注 `【工程补充设计】`，严禁以“片段未给出”为由拒绝设计。
3. **公式规范**：所有行内变量和公式必须用单个 `$` 包裹（如 `$A_M$`），独立公式块必须用 `$$` 独占一行包裹，严禁出现裸露的 LaTeX 代码或符号重复换行。

请严格按以下 5 个标题结构输出，不要删减或合并章节：

### 1. 核心算法到底是怎么跑的（原理与伪代码）
- 先用 3~4 句通俗的工程语言概括整个算法的工作闭环（谁做决策、谁执行、怎么根据反馈调整）[p.X]。
- 列出算法的输入（Input）、输出（Output）和核心状态变量。
- 给出清晰的分步伪代码（Pseudocode），还原核心执行与训练（如 SFT/DPO 或规划器）流程。

### 2. 原文实验设定与当前缺口
- **论文里测了什么**：用列表说明原文的任务场景、评估指标（用大白话解释指标含义，附规范公式）以及对比基线 [p.X]。
- **复现缺了什么**：客观列出缺失的数据集、模拟器细节和关键超参。

### 3. 没有原数据集时的替代仿真方案【工程补充设计】
- 针对论文的任务特点，设计一个最小可行的 Python 合成数据/仿真环境生成器。
- 具体说明：每条样本包含哪些字段、建议生成多少条样本、如何构造“正常场景”和“需求变更/执行失败”等边界测试样本，以及它和原论文场景的差异。

### 4. Baseline 与算法对比实验设计【工程补充设计】
- **最小可运行 Baseline（2 个）**：设计不依赖论文复杂组件的基准方法（如纯规则策略、无反馈单步决策基线），说明各自的实现逻辑。
- **对比与消融实验表**：输出包含 `方法名称 | 核心改动/控制变量 | 预期指标变化趋势 | 验证的核心假设` 四列的 Markdown 表格（需覆盖 Baseline、关键模块消融变体、完整算法）。

### 5. 最小落地执行步骤（MVP Checklist）
- 给出 3~4 步从零跑通“合成数据生成 → Baseline 基准测试 → 接入核心算法对比”的具体开发顺序。"""


PAPER_SKILLS: dict[str, SkillSpec] = {
    "method_fusion": SkillSpec(
        id="method_fusion", name="方法融合", top_k=8, window_expand=0,
        toc_pattern=r"method|architecture|framework|algorithm|experiment|evaluation",
        english_probe="method architecture algorithm input output training evaluation",
        system_prompt="""你是算法工程师。以当前聚焦论文为主，其余各篇为参考，逐篇按论文名称和页码引用原文。
依次写出各篇方法的输入输出与适用条件、可迁移模块及冲突、融合接口与伪代码、基线及消融验证表。
明确标注工程假设，不捏造实验结果。不兼容时说明原因并给最小适配方案。""",
    ),
    "tech_roadmap": SkillSpec(
        id="tech_roadmap",
        name="生成核心技术路线与模块拆解",
        toc_pattern=r"(introduction|overview|framework|architecture|system\s*model|method|approach|design)",
        english_probe="system architecture framework workflow pipeline modules data flow formulation",
        top_k=14,
        window_expand=1,
        system_prompt=TECH_ROADMAP_PROMPT,
    ),
    "method_critique": SkillSpec(
        id="method_critique",
        name="分析模型假设与方法局限性",
        toc_pattern=r"(formulation|assumption|analysis|bound|complexity|experiment|discussion|limitation|conclusion)",
        english_probe="assumption limitation complexity overhead scalability approximation edge case failure discussion",
        top_k=14,
        window_expand=1,
        system_prompt=METHOD_CRITIQUE_PROMPT,
    ),
    "repro_experiment_design": SkillSpec(
        id="repro_experiment_design",
        name="提炼核心算法并设计替代仿真与 Baseline",
        toc_pattern=r"(architecture|method|framework|formulation|system\s*model)",
        english_probe="algorithm pseudocode training setup hyperparameters baselines evaluation metrics dataset cohort",
        top_k=16,
        window_expand=0,
        system_prompt=REPRO_EXPERIMENT_DESIGN_PROMPT,
    ),
}


_INTENT_ROUTING_RULES: list[tuple[SkillId, re.Pattern[str]]] = [
    (
        "repro_experiment_design",
        re.compile(
            r"(复现|还原算法|提炼算法|提炼核心算法|没有数据|缺数据|无数据|缺少数据|没有公开数据|无公开数据|baseline|对比实验)",
            re.IGNORECASE,
        ),
    ),
    (
        "method_critique",
        re.compile(
            r"(局限性|缺点|不足|前提假设|失效场景)",
            re.IGNORECASE,
        ),
    ),
    (
        "tech_roadmap",
        re.compile(
            r"(技术路线|整体框架|模块拆解|架构梳理)",
            re.IGNORECASE,
        ),
    ),
]


def get_skill_spec(skill_id: str | None) -> SkillSpec | None:
    if not skill_id:
        return None
    cleaned = skill_id.strip()
    if not cleaned:
        return None
    spec = PAPER_SKILLS.get(cleaned)
    if spec is None:
        raise HTTPException(status_code=400, detail=f"未知的 skill_id: {cleaned}")
    return spec


def detect_skill_from_query(query: str) -> SkillSpec | None:
    """Lightweight keyword intent router when free-text `skill_id` is null/empty."""
    text = (query or "").strip()
    if not text:
        return None
    for target_id, pattern in _INTENT_ROUTING_RULES:
        if pattern.search(text):
            return PAPER_SKILLS[target_id]
    return None


def resolve_skill(skill_id: str | None, query: str) -> SkillSpec | None:
    """Resolve explicit `skill_id` or fallback to free-chat keyword intent routing."""
    explicit = get_skill_spec(skill_id)
    if explicit is not None:
        return explicit
    return detect_skill_from_query(query)
