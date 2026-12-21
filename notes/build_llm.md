# Build an LLM: From Computing Foundations to Research Agents

## Abstract

This manual explains how to build the software foundations of a language model, train a small model from random initialization, deploy an existing open-weight model, improve its behavior, and build and use agents. The starting machine has a CPU, NVIDIA GPU, Linux, and working C, C++, Python, and CUDA toolchains.

There are two meanings of “from scratch” in this manual. **Level 1** implements the learning framework using those basic tools. **Level 2** uses PyTorch, but implements and trains the language model itself. They are separate projects: completing a production-quality framework is not a prerequisite for learning LLM training. An educational model can demonstrate the whole pipeline on modest hardware; matching a frontier model requires a very different data and compute budget.

**Documentation checked: December 4, 2026.** Repository defaults, supported hardware, and command-line interfaces change. Record a commit and dependency lockfile for each experiment. Commands below are instructions for the reader; they were checked against documentation where cited, but no GPU training or deployment was executed when preparing this manual. Numerical configurations are proposed starting points, not measured performance guarantees.

## Roadmap and prerequisites

| Level | Main question | Concrete outcome |
| --- | --- | --- |
| [1. Framework](#level-1-build-a-deep-learning-framework) | How do tensors, differentiation, CUDA, and collectives work? | A small CPU/GPU framework that trains on multiple GPUs |
| [2. Training](#level-2-train-an-llm) | How does raw text become a conversational model? | Tokenizer, pretrained model, instruction model, evaluations, and inference |
| [3. Deployment](#level-3-deploy-an-llm) | How do I run downloaded weights locally? | A working local model and API |
| [4. Enhancement](#level-4-enhance-the-local-llm) | How do I improve speed, reasoning, context, reliability, and preferences? | Measured improvements over a fixed baseline |
| [5. Agent construction](#level-5-build-an-agent) | How does a model operate tools and complete tasks? | A bounded tool-using agent built on hosted APIs |
| [6. Agent practice](#level-6-make-full-use-of-ai-agents) | How do I turn existing agents into useful research collaborators? | Reproducible workflows for code, papers, mathematics, and experiments |

For the shortest practical path, complete Level 2, then Levels 3–4, and use Level 6 throughout. Study Level 1 when you want to understand or improve the runtime. Level 5 is independent of training your own model.

Prerequisites are Python programming, basic C/C++ memory management, matrix multiplication, derivatives and the chain rule, probability and cross-entropy, and Linux processes and files. Learn CUDA grids, blocks, threads, memory hierarchy, and synchronization during Level 1.

Inspect the machine before choosing a project:

~~~bash
nvidia-smi
nvcc --version
python3 --version
cc --version
~~~

Record GPU model/count/VRAM, driver version, CPU RAM, free disk space, and the GPU interconnect. A CUDA-enabled Python wheel includes runtime dependencies but still needs a compatible NVIDIA driver. Compiling custom kernels also needs an appropriate local toolkit and compiler.

Use a separate environment for each project. Keep source code, data, checkpoints, and experiment outputs in distinct directories. Treat dataset licenses, weight licenses, and software licenses as separate constraints.

## Level 1: Build a deep learning framework

### 1.1 Define the implementation boundary

Build a compact framework with tensors, reverse-mode automatic differentiation, neural-network modules, optimizers, CUDA execution, and synchronous data-parallel training. PyTorch is a framework; Hugging Face Transformers is a higher-level model library built on frameworks.

For the strict track, use Python's standard library and your own C/C++/CUDA code. Implement storage and numerical kernels yourself. You can use reference results from another framework in a separate validation environment, but the training implementation must not depend on that framework.

For a practical extension, replace your GEMM with cuBLAS and your collective implementation with NCCL after understanding the primitives. These are external libraries and explicitly relax the strict boundary. Reimplementing a driver, compiler, operating system, or every optimized vendor kernel is outside this manual's scope.

### 1.2 Build in an order that exposes errors early

| Milestone | Implement | Acceptance check |
| --- | --- | --- |
| A. Scalar differentiation | Values, parent references, local derivatives, topological backward pass | Compare derivatives of a branched expression with finite differences |
| B. CPU tensors | Storage, shape, strides, dtype, indexing, views, broadcasting | Compare small operations with hand calculations, including non-contiguous views |
| C. Tensor differentiation | Backward rules, gradient accumulation, graph lifetime | Gradient checks for every differentiable primitive |
| D. Training interface | Parameters, modules, losses, SGD, AdamW, serialization | Fit a small regression task and overfit a tiny classification batch |
| E. CUDA backend | Device storage, transfers, kernels, streams, launch/error handling | CPU/GPU forward and backward agreement |
| F. Multiple GPUs | Replicated models, gradient collectives, synchronized update | Match a single-GPU global-batch update within numerical tolerance |
| G. Language-model demo | Embedding, normalization, causal attention, MLP | Train a tiny character model with your own framework |

#### Tensor storage and operations

Represent a tensor as a storage owner plus a view: data pointer, shape, strides, offset, dtype, device, and a requires-gradient flag. A transpose can change strides without moving data. A reshape sometimes requires a copy; specify when it is legal as a view.

Implement allocation/free, contiguous copies, elementwise arithmetic, reductions, matrix multiplication, transpose/reshape, gather, and scatter-add. Then add exp/log, stable softmax, cross-entropy, normalization, and activations. An embedding lookup is gather in the forward pass and scatter-add in the backward pass; repeated token IDs must accumulate into the same row.

Broadcasting needs an inverse in backward: sum the upstream gradient over expanded dimensions. For a two-dimensional product Y = AB:

$$
\frac{\partial L}{\partial A}=\frac{\partial L}{\partial Y}B^\top,
\qquad
\frac{\partial L}{\partial B}=A^\top\frac{\partial L}{\partial Y}.
$$

Define reduction axes and keep-dimension behavior precisely. Many apparent optimizer bugs are incorrect broadcasting or reduction gradients.

#### Reverse-mode automatic differentiation

Each operation records its inputs and a backward function, saving only the values that its derivative needs. Starting from a scalar loss with gradient 1, visit the graph in reverse topological order and add each local contribution to its input gradients.

Check the graph x → x² → x² + x: the two paths to x must both contribute. Also test shared parameters used multiple times, disconnected inputs, and accumulated gradients across microbatches. Initially disallow in-place writes to values saved for backward. Add explicit no-gradient inference mode and gradient clearing.

Use central finite differences on tiny CPU float64 tensors:

$$
g_i^{\mathrm{FD}}=
\frac{L(\theta+\epsilon e_i)-L(\theta-\epsilon e_i)}{2\epsilon}.
$$

Start around epsilon = 10^-6, avoid nondifferentiable points, and compare using combined absolute/relative tolerances. Vary epsilon when cancellation or truncation error dominates. Large GPU kernels are poor places to debug calculus.

#### Modules and optimizers

A Module must recursively register parameters and submodules, expose train/eval modes, and save/load named tensors. Implement Linear, Embedding, LayerNorm or RMSNorm, a simple activation, and a sequential container.

Implement SGD first, then Adam with first/second moments and bias correction. Add AdamW's decoupled weight decay, parameter groups, gradient clipping, and a learning-rate schedule. Save optimizer moments and step count with weights; otherwise a “resume” changes the optimization trajectory.

### 1.3 Add CUDA execution

Start with vector addition and a reduction, then a naive GEMM, a tiled shared-memory GEMM, softmax, normalization, and their backward operations. Get float32 correct before using half precision.

Separate device memory allocation, kernel dispatch, and tensor semantics. Validate bounds and synchronize when diagnosing asynchronous errors. Time kernels using CUDA events after warm-up; a host timer can otherwise measure only launch time. Measure transfer time separately.

Optimize the operation with the largest measured cost. Coalesced access, tiling, fewer kernel launches, and reduced intermediate memory traffic usually matter before sophisticated scheduling. A fused kernel must preserve the mathematical operation and its gradient. Consult NVIDIA's [CUDA Programming Guide](https://docs.nvidia.com/cuda/cuda-programming-guide/) for execution, memory, and multi-GPU semantics.

Mixed precision introduces additional decisions: accumulation precision, optimizer-state precision, numerically sensitive reductions, and overflow handling. FP16 commonly needs loss scaling; BF16 has a wider exponent range but still requires numerical checks.

### 1.4 Train on multiple GPUs

First implement synchronous data parallelism. Each GPU has a full model replica and processes different examples:

1. Initialize identical parameters and optimizer state.
2. Split one global batch into equally weighted local batches.
3. Compute local forward and backward passes.
4. Sum corresponding gradients across GPUs and divide by the correct global normalization.
5. Apply identical optimizer updates on every replica.

For the strict implementation, begin with a correctness-only reduction through host memory. Then use peer transfers where supported and implement a ring reduce-scatter followed by all-gather. Partition a flattened gradient buffer into chunks; arrange that each rank sends and receives the expected chunk in the same order at every step. Handle non-divisible buffer lengths, device synchronization, and failure propagation.

A host reduction teaches semantics but will not scale well. The practical track uses NCCL's collective operations; see the [NCCL documentation](https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/). Distinguish the communication primitive from the training policy that decides when and how to reduce gradients.

If local batches have different numbers of valid tokens, averaging local mean losses equally is wrong. Reduce summed gradients and normalize by the total valid-token count, accounting for whether your collective returns a sum or an average. Verify this with deliberately unequal masks.

Data parallelism increases throughput but replicates memory. Later extensions include sharding optimizer state, gradients, and parameters; tensor parallelism for splitting matrix operations; and pipeline parallelism for splitting layers. Implement these only after synchronous replication is correct.

**Level 1 is complete when** your framework trains a small model on CPU, on one GPU, and on two GPUs; gradients pass numerical checks; a checkpoint resumes; and multi-GPU results agree with a single-device reference at the same global batch. Report correctness, throughput, peak memory, and scaling efficiency separately.

## Level 2: Train an LLM

### 2.1 Combine the two reference projects

Use [Raschka's LLMs-from-scratch](https://github.com/rasbt/LLMs-from-scratch) as the conceptual path: text processing → attention → GPT → pretraining → instruction tuning. Its main chapter examples teach a small GPT-style implementation in PyTorch. Appendix A covers framework basics and Appendix E covers LoRA.

Use [Karpathy's nanochat](https://github.com/karpathy/nanochat) as the systems path: tokenizer and data preparation → training → evaluation → supervised fine-tuning → chat inference. Read its run scripts alongside the modules they invoke. Its current architecture and optimizer differ from a textbook GPT-2; porting ideas does not mean copying checkpoint tensors between the repositories.

The curriculum below is a proposed synthesis. The suggested project layout and teaching configurations are our own design; they are not extra commands already provided by either repository.

| Stage | Read or inspect | Implement yourself | Evidence to retain |
| --- | --- | --- | --- |
| Text and tokens | Raschka ch02; nanochat tokenizer/data modules | A tokenizer interface and shifted-token loader | Round-trip tests and data manifest |
| Attention | Raschka ch03 | Reference causal multi-head attention | Mask and gradient checks |
| Decoder | Raschka ch04; nanochat model code | A small GPT, then selected modern variants | Shape trace and parameter count |
| Pretraining | Raschka ch05; nanochat training scripts | A reproducible training/evaluation loop | Loss curves and resumable checkpoints |
| Instruction tuning | Raschka ch07; nanochat SFT code | Chat formatting and answer-loss masking | Fixed instruction evaluation |
| Efficient adaptation | Raschka Appendix E; PEFT | Optional LoRA experiment | Quality/memory comparison |
| Full pipeline | nanochat run scripts | A documented run of your chosen configuration | Model card and inference transcript |

Keep two implementations: a readable reference that prioritizes understanding, and an optimized version introduced only after their outputs agree. Do not change architecture, tokenizer, optimizer, and data mixture in one experiment.

### 2.2 Set a feasible target

Choose a task before choosing a parameter count. A first model might complete short scientific prose and obey simple instructions. It should demonstrate the learning pipeline; it will not be a reliable source of neuroscience or physics knowledge.

Suggested milestones:

| Milestone | Example scale | Purpose |
| --- | --- | --- |
| Smoke run | 2–4 layers, width 128–256, context 128–256 | Check tensor shapes, loss, checkpoints, and generation |
| Educational model | Roughly 10–100M parameters | Learn corpus preparation and real pretraining behavior |
| Systems experiment | A model selected from measured memory/throughput | Practice distributed training and post-training |
| Useful local assistant | Downloaded pretrained weights, then adapt | Obtain capability without paying for general pretraining |

These are categories, not VRAM guarantees. Vocabulary size alone contributes Vd parameters to an embedding table. A proposed teaching configuration is V = 8,192, L = 6, d = 384, six heads, MLP width 1,536, and context T = 512. With a conventional 4d MLP, tied embeddings, and negligible bias/norm terms:

$$
P\approx Vd+12Ld^2\approx 13.8\text{ million}.
$$

Untying the output head adds approximately another Vd parameters. Count the actual tensors rather than relying on this approximation for modern variants.

Estimate training work for a dense decoder:

$$
C\approx 6PD,\qquad
t\approx\frac{6PD}{F_{\mathrm{sustained}}}.
$$

P is parameter count, D is processed training tokens, and F_sustained is aggregate measured FLOP/s. Long-context attention and other overhead can make this approximation inaccurate. Historical compute-optimal scaling provides a starting hypothesis about data/model balance, not a rule that every model must see the same tokens per parameter; see [Training Compute-Optimal Large Language Models](https://arxiv.org/abs/2203.15556).

For example, 14M parameters and 200M processed tokens imply about 1.68 × 10^16 FLOPs under that approximation. This is an arithmetic budget example, not a claim about the time or quality of a real run. Measure a representative warm-up run and extrapolate using tokens/s.

Training memory includes weights, gradients, optimizer state, saved activations, attention workspaces, and allocator overhead. An FP32 AdamW implementation can need roughly 16 bytes per parameter before activations: four each for weights, gradients, and two moment tensors. Mixed-precision implementations vary because some keep master weights or use different gradient dtypes. Inference weight size cannot predict training VRAM.

### 2.3 Create a reproducible workspace

For your own teaching implementation, use an organization such as:

~~~text
my_llm/
  configs/           # model, data, optimizer, runtime settings
  src/
    tokenizer.py
    data.py
    model.py
    train.py
    evaluate.py
    generate.py
  tests/             # mathematical and integration checks
  manifests/         # sources, licenses, hashes, split assignments
  runs/              # one directory per experiment
~~~

Create this project when you implement the curriculum; this manual does not create it. Keep large corpora and weights outside source control. A run directory should contain the resolved configuration, code commit, package versions, tokenizer hash, dataset manifest hash, seed, and evaluation settings.

Install Git and uv if absent, using the official [uv installation instructions](https://docs.astral.sh/uv/getting-started/installation/). For the reference repositories:

~~~bash
git clone https://github.com/rasbt/LLMs-from-scratch.git
git clone https://github.com/karpathy/nanochat.git

cd nanochat
git rev-parse HEAD
uv sync --locked --extra gpu
source .venv/bin/activate

python - <<'PY'
import torch
print("torch:", torch.__version__)
print("wheel CUDA:", torch.version.cuda)
print("CUDA available:", torch.cuda.is_available())
if torch.cuda.is_available():
    print("device:", torch.cuda.get_device_name(0))
    print("BF16 supported:", torch.cuda.is_bf16_supported())
    x = torch.randn(128, 128, device="cuda")
    print("matmul:", (x @ x.T).shape)
PY
~~~

Run these from a directory where the clone names do not already exist. A recorded commit identifies the checkout; use that recorded revision for future reproduction rather than silently pulling updates. The checked nanochat dependency file provides separate CPU/GPU extras and a pinned PyTorch dependency; preserve its lockfile and check driver compatibility instead of replacing packages ad hoc. See its [dependency configuration](https://github.com/karpathy/nanochat/blob/master/pyproject.toml).

Use a separate environment for Raschka's repository and follow its own setup instructions. Do not force both repositories into one environment. A CUDA import check is only an environment test, not proof that your training implementation is correct.

### 2.4 Prepare data before increasing model size

#### Choose a corpus and split it at the source

Begin with a small, legally usable corpus that you can inspect: public-domain text, appropriately licensed technical documents, or a documented subset of an open dataset. A narrow corpus is useful for debugging but limits general capability.

Create a manifest with source URI, acquisition date, license, content hash, document ID, language, approximate token count, and split. Keep the raw files immutable and write cleaned data separately.

Perform cleaning in a traceable order:

1. Decode text consistently and remove obvious extraction failures and boilerplate.
2. Preserve mathematics, code indentation, units, and reference boundaries where they matter.
3. Remove exact duplicates and inspect near duplicates.
4. Group related versions, papers, repositories, or subjects before assigning train/validation/test splits.
5. Filter contamination against your held-out evaluation tasks.
6. Measure the distribution of lengths, languages, domains, and repeated templates.

Split documents before chunking. Adjacent chunks from one paper should not appear on opposite sides of the evaluation split. In neuroscience, split by subject/session when examples share biological measurements; in code, split by repository when copied files or tests create leakage.

Keep a frozen test set that does not guide prompt selection, mixture weights, or hyperparameters. Use validation for those choices. Keep a general-language validation set as well as a domain set so that specialization damage is visible.

#### Tokenize and pack

Start with a byte or character tokenizer to debug the loader. Then implement a simple byte-pair encoding trainer on a tiny corpus to understand pair counts, merges, special tokens, and encoding/decoding. For larger Level 2 runs, an existing tokenizer implementation is allowed.

Train a new tokenizer only on training documents. Alternatively reuse an existing tokenizer unchanged. Once pretraining starts, freeze its token-to-ID mapping. Changing it invalidates embedding rows unless you explicitly remap or retrain them.

Evaluate round-trip behavior on English, Chinese, Unicode symbols, LaTeX, source code, and malformed input. Measure tokens per byte or character and the distribution of sequence lengths. A vocabulary that compresses English well may handle mathematics or Chinese poorly.

Insert explicit document boundaries. Pack documents into fixed-length blocks for efficiency. Decide whether attention can cross document boundaries and document that decision; independent-document packing needs a suitable block mask. Make validation packing reproducible.

For tokens s_0, …, s_T:

~~~python
x = tokens[:-1]  # [s_0, ..., s_(T-1)]
y = tokens[1:]   # [s_1, ..., s_T]
~~~

Batch tensors have shape [B, T]. Confirm the one-token shift by printing decoded examples. Padding positions must not contribute to loss. For distributed loading, shard examples across ranks without accidental overlap and save enough loader state to resume.

### 2.5 Implement the model, from readable GPT to modern variants

#### Trace every shape

Let B be batch size, T sequence length, V vocabulary size, d hidden width, H attention heads, and d_h = d/H. The reference model maps:

~~~text
token IDs                     [B, T]
token + position embeddings   [B, T, d]
L decoder blocks              [B, T, d]
final normalization           [B, T, d]
output projection             [B, T, V]
~~~

Use a decoder-only causal Transformer. In a pre-normalized block:

$$
u=x+\operatorname{Attention}(\operatorname{Norm}(x)),
\qquad
x_{\mathrm{next}}=u+\operatorname{MLP}(\operatorname{Norm}(u)).
$$

For each head:

$$
Q=XW_Q,\quad K=XW_K,\quad V_{\mathrm{head}}=XW_V,
$$

$$
A=\operatorname{softmax}\left(\frac{QK^\top}{\sqrt{d_h}}+M\right),
\qquad O=AV_{\mathrm{head}},
$$

where M_ij is zero for j ≤ i and negative infinity for j > i. Softmax acts over key positions. Concatenate head outputs and project back to d. Distinguish the head values V_head from vocabulary size V.

First implement explicit attention scores and verify them on small tensors. Modify a future input token and confirm that logits at earlier positions do not change in evaluation mode. Then substitute an optimized attention primitive and compare outputs and gradients with the reference.

#### Introduce modern components one at a time

| Component | Why study it? | Check before adopting |
| --- | --- | --- |
| Learned positions → RoPE | Relative position structure through rotating queries/keys | Full-sequence and cached positions agree |
| LayerNorm → RMSNorm | Different normalization with a simpler statistic | Epsilon, precision, and parameterization match your design |
| GELU MLP → gated MLP such as SwiGLU | Alternative feature gating | Account for the changed projection count and width |
| Multi-head → grouped-query attention | Fewer K/V heads reduce KV-cache size | Query-head grouping and head dimensions are valid |
| Explicit scores → fused attention | Reduce memory traffic and intermediate storage | Mask, dropout, dtype, and numerical tolerances agree |
| Untied → tied embeddings | Fewer parameters | Shared gradients accumulate correctly |

These are choices, not a package that every “modern LLM” must use. The checked [nanochat model implementation](https://github.com/karpathy/nanochat/blob/master/nanochat/gpt.py), for example, uses RoPE, QK normalization, an untied output head, squared-ReLU MLPs, and GQA support. Read the implementation rather than assuming it uses SwiGLU.

FlashAttention computes exact attention with a different memory-access strategy; it does not remove dense attention's quadratic arithmetic dependence on sequence length. The original [FlashAttention paper](https://arxiv.org/abs/2205.14135) explains the IO-aware approach.

### 2.6 Write the objective and training loop

Pretraining minimizes next-token negative log-likelihood:

$$
\mathcal L_{\mathrm{LM}}
=-\frac{1}{N_{\mathrm{valid}}}
\sum_{b,t}m_{b,t}\log p_\theta(y_{b,t}\mid x_{b,\le t}),
$$

where m selects valid targets. Compute cross-entropy from logits with a numerically stable implementation; do not softmax logits before passing them to a loss that already performs log-softmax.

A uniform predictor has loss approximately ln(V). This is a useful initial check, not an exact requirement for every random initialization. Perplexity is exp(loss) for a natural-log loss. Compare perplexity only with the same tokenizer and evaluation convention.

For the teaching model, start with AdamW, a conservative learning rate, warm-up, decay, and gradient clipping. An initial sweep might try peak learning rates 1e-4, 3e-4, and 1e-3 on the same short budget. Exclude bias and normalization parameters from weight decay as a starting convention; document the groups. Nanochat uses a different optimizer design, so its learning rates are not transferable to this AdamW baseline.

The following **illustrative single-GPU loop** assumes equal-sized microbatches with no ignored targets and an already constructed model, loader, optimizer, and schedule:

~~~python
model.train()
for step in range(num_steps):
    optimizer.zero_grad(set_to_none=True)
    for micro in range(accumulation_steps):
        x, y = next(train_iterator)
        x, y = x.to(device), y.to(device)
        with torch.autocast(
            device_type="cuda", dtype=torch.bfloat16, enabled=use_bf16
        ):
            logits = model(x)
            loss = torch.nn.functional.cross_entropy(
                logits.reshape(-1, logits.size(-1)), y.reshape(-1)
            )
        (loss / accumulation_steps).backward()
    grad_norm = torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
    optimizer.step()
    scheduler.step()
~~~

Use BF16 only when supported. For an FP16 path, add a gradient scaler and unscale before clipping. For padded or answer-masked data, weight by the actual valid-target count across the accumulated batch rather than assuming every microbatch contributes equally. The example omits distributed synchronization, validation, and checkpointing; implement them explicitly.

The processed tokens per optimizer step, for equal unpadded batches, are:

$$
B_{\mathrm{tokens}}=
N_{\mathrm{GPU}}\,B_{\mathrm{micro}}\,T\,K,
$$

where K is accumulation steps. Increasing accumulation preserves a desired global batch when device memory is limited; it does not make a single sequence fit if that sequence itself exceeds memory.

#### Debug before running a real budget

1. Run one forward/backward/update and check finite losses and gradients.
2. Overfit one small batch with dropout disabled; loss should fall sharply.
3. Confirm the causal mask and input/target shift.
4. Compare evaluation before/after save and reload.
5. Compare a resumed run with an uninterrupted short run under the same settings.
6. Run a small held-out validation pass and decode generated samples.

Do not interpret a successful overfit as generalization. It is a test of whether the pipeline can learn at all.

### 2.7 Scale the implementation carefully

Measure GPU utilization, tokens/s, peak allocated memory, data-loading time, and checkpoint overhead. Synchronize around timing and exclude compilation/warm-up from steady-state measurements.

For your PyTorch implementation, begin with one process per GPU and DistributedDataParallel (DDP). Set the local CUDA device before constructing the replica, initialize the process group, shard data, and keep the same number and order of collective calls on all ranks. Set the distributed sampler's epoch when relevant.

DDP synchronizes gradients; it does not shard inputs for you. During accumulation, use no_sync on the first K−1 microbatches and synchronize the final backward pass, with the documented context enclosing forward as well as backward. Compare one distributed update with a single-GPU update using the same global examples. See the [PyTorch DDP design note](https://docs.pytorch.org/docs/stable/notes/ddp.html).

Use activation checkpointing when saved activations dominate memory. Use FSDP or another state-sharding strategy when model/optimizer state does not fit per GPU; that requires a checkpoint and optimizer integration designed for sharding. Consult the [FSDP2 tutorial](https://docs.pytorch.org/tutorials/intermediate/FSDP_tutorial.html) for the installed PyTorch version. Tensor and pipeline parallelism add further communication complexity and are later topics.

Apply optimizations separately: BF16 → optimized attention → better packing/loading → compilation → sharding if needed. Validate quality and numerical agreement after each change. Faster training with a broken mask is not progress.

### 2.8 Checkpoint and evaluate the base model

Save model configuration and weights, optimizer/scheduler/scaler state, completed step, processed token count, RNG states, tokenizer assets/hash, and dataset/loader position. In distributed jobs some state is rank-specific. Write to temporary paths and finalize a checkpoint only after all required pieces exist.

A restart can be statistically reproducible without being bitwise identical: kernel nondeterminism, world size, hardware, and software versions matter. State which standard you achieved.

Build a fixed evaluation suite:

| Dimension | Measurement | Common mistake |
| --- | --- | --- |
| Language modeling | Held-out token NLL; optionally bits per byte | Comparing different tokenizers using raw token loss |
| Domain adaptation | Separate domain/general validation | Reporting only the domain that improved |
| Mathematics | Answer extraction with exact or symbolic verification | Accepting plausible derivations with wrong answers |
| Coding | Hidden functional tests and runtime limits | Passing only examples shown in the prompt |
| Scientific factuality | Source-supported claims and citation validity | Treating fluency as evidence |
| Instruction following | Format, constraints, and correctness | Grading presentation while ignoring task success |
| Efficiency | Tokens/s, latency, memory under fixed workloads | Comparing different context lengths or batch sizes |

For byte-normalized NLL, divide the total negative log-likelihood by the number of represented text bytes and by ln(2). Specify boundary-token handling; special tokens have no ordinary text-byte length.

Use [lm-evaluation-harness](https://github.com/EleutherAI/lm-evaluation-harness) when the model can be exposed through a supported backend or adapter. Keep versions, prompt templates, few-shot examples, and decoding settings fixed. A benchmark result is evidence about the specified tasks, not a general intelligence score.

Decide promotion criteria before training: a finite stable run, validation improvement over an untrained baseline, no serious general-domain regression after specialization, and a reproducible checkpoint. Preserve failed runs and their diagnosis.

### 2.9 Turn completion into conversation with supervised fine-tuning

A base model learns to continue text. An instruction model learns to respond to user messages in a particular serialization. SFT is still next-token training, but on demonstrations of the behavior you want.

Create examples containing a user request and a verified assistant response. Include multi-turn examples only after single-turn formatting works. For scientific work, useful categories include explaining a concept, deriving a result with stated assumptions, writing tested code, summarizing supplied evidence, and acknowledging missing information.

Represent messages structurally before rendering them:

~~~json
{
  "messages": [
    {"role": "user", "content": "State the one-dimensional heat equation and define its symbols."},
    {"role": "assistant", "content": "For constant diffusivity, ∂u/∂t = α ∂²u/∂x². Here u is temperature, x is position, t is time, and α is thermal diffusivity. Initial and boundary conditions are needed to specify a solution."}
  ]
}
~~~

The JSON is a proposed data format, not a format consumed unchanged by every trainer. Convert it to the trainer's expected dataset schema.

Use role delimiters, end-of-turn tokens, and generation prefixes consistently. For downloaded weights, use the model's own chat template. For your own model, define and version one template and train its special-token embeddings. Avoid adding the same BOS/EOS token twice. See the [Transformers chat-template guide](https://huggingface.co/docs/transformers/en/chat_templating).

For an assistant-only objective, set labels for system/user/padding positions to the loss function's ignore index, commonly −100. Retain those tokens in the input and attention context. Compute loss on assistant responses, including the intended turn-ending token. Verify the mask by printing which decoded tokens contribute to loss.

Inspect truncation: a long user prompt may leave no supervised answer tokens. Remove or repack such examples rather than silently dividing by zero or training on nothing. Split by task family, source, and paraphrase group to reduce leakage.

Start with a small, high-quality dataset and a lower learning rate than pretraining. Compare checkpoints on instruction correctness, general language quality, and held-out task families. More epochs over low-quality demonstrations can teach confident mistakes and erase useful behavior.

**Acceptance check:** on unseen prompts, the SFT model follows the requested format and gives correct answers more often than the base model, while retaining reasonable completion quality. Report failures as well as successes.

### 2.10 Add parameter-efficient and preference training

#### LoRA and QLoRA

LoRA freezes a pretrained matrix W_0 and learns a low-rank update:

$$
W=W_0+\frac{\alpha}{r}BA,
\qquad
A\in\mathbb R^{r\times d_{\mathrm{in}}},
\quad B\in\mathbb R^{d_{\mathrm{out}}\times r}.
$$

Choose target projections deliberately. A first experiment might compare ranks 8 and 16 with the same data and budget; this is a suggested sweep, not a universal optimum. Save the base model revision, target-module names, adapter configuration, and tokenizer with the adapter. Consult [PEFT's LoRA documentation](https://huggingface.co/docs/peft/en/developer_guides/lora) for implementation support.

QLoRA trains adapters through a frozen quantized base. It reduces base-weight memory, but activations and other training state still occupy memory. A training-time quantization format is not automatically a format your serving engine can load. See the [QLoRA paper](https://arxiv.org/abs/2305.14314).

For the small model you trained yourself, full SFT may be simpler. LoRA becomes particularly useful when adapting downloaded models whose full optimizer state would be too large.

#### Preference optimization

SFT teaches example answers; preference training teaches comparisons. Build pairs with the same prompt and two candidate responses: chosen and rejected. Prefer answers because they are correct, supported, appropriately concise, and stylistically suitable, rather than simply longer.

A proposed preference record:

~~~json
{
  "prompt": "Explain what a low validation loss demonstrates.",
  "chosen": "It shows good predictive performance on that validation distribution. It does not by itself establish factual reliability or performance on a different task.",
  "rejected": "It proves the model understands the subject and can answer any related question accurately."
}
~~~

Standard direct preference optimization (DPO) uses a policy and a fixed reference policy:

$$
\mathcal L_{\mathrm{DPO}}=
-\mathbb E\log\sigma\left[
\beta\left(
\log\frac{\pi_\theta(y^+\mid x)}{\pi_{\mathrm{ref}}(y^+\mid x)}
-\log\frac{\pi_\theta(y^-\mid x)}{\pi_{\mathrm{ref}}(y^-\mid x)}
\right)\right].
$$

Here sequence log-probabilities cover the response tokens. Keep prompt formatting identical across both responses and the reference calculation. Begin from the SFT model and evaluate on held-out preference pairs and task correctness. The [DPO paper](https://arxiv.org/abs/2305.18290) supplies the derivation; [TRL's DPO trainer](https://huggingface.co/docs/trl/en/dpo_trainer) is a practical implementation route.

DPO is optional in the first project. It does not inject missing scientific knowledge automatically. Preference labels can reward sycophancy or confident prose unless the rubric explicitly prioritizes correctness.

#### Reasoning-oriented reinforcement learning

After a strong supervised baseline, experiment with tasks that have checkable outcomes: arithmetic, symbolic equivalence, or code with hidden tests. Sample responses, score them with a verifier, and update the model while monitoring drift and general capability.

Methods such as GRPO compare groups of sampled responses; see [TRL's GRPO guide](https://huggingface.co/docs/trl/en/grpo_trainer). Generation itself can dominate cost. Evaluate on unseen problems, inspect reward hacking, and separate actual correctness from longer reasoning text. This is an advanced optional stage, not a prerequisite for a functioning chat model.

### 2.11 Implement generation and a KV cache

Begin with a slow correct sampler:

1. Encode the prompt with the exact training tokenizer/template.
2. Run a forward pass and select the final position's logits.
3. Choose the next token with greedy decoding or a documented sampling rule.
4. Append it and repeat until a stop token or output limit is reached.
5. Decode the generated suffix.

Use evaluation mode and disable gradients. Temperature rescales logits; top-k or top-p limits the sampling candidates. Lower temperature does not guarantee factuality. Record decoding settings for every comparison.

Then add a key/value cache. Prefill computes the prompt's K/V tensors once; decode computes only the new token's projections and attends to the retained cache. Match RoPE positions, masks, and cache lengths carefully.

Check cached and uncached next-token logits on the same prefixes with a numerical tolerance. Test single-token prompts, multiple decoding steps, stop tokens, and batch padding. Sampling can diverge after tiny numerical differences; compare logits before comparing whole sampled stories.

Package model configuration, weights, tokenizer, template, generation defaults, and a short model card together. A hand-written architecture is not automatically compatible with a third-party inference engine: export or implement the appropriate model adapter and verify output equivalence.

### 2.12 Run the nanochat path as an integration exercise

The commands here target the source checked while preparing this manual. Run them from the nanochat repository root with its virtual environment active. Read the help and selected scripts at your recorded commit:

~~~bash
python -m nanochat.dataset --help
python -m scripts.tok_train --help
python -m scripts.base_train --help
python -m scripts.base_eval --help
python -m scripts.chat_sft --help
python -m scripts.chat_eval --help
python -m scripts.chat_cli --help
~~~

#### A. Run a bounded smoke test

Use a dedicated artifact directory. The following proposed configuration deliberately checks plumbing with very little training:

~~~bash
export NANOCHAT_BASE_DIR="$PWD/.artifacts/smoke"
python -m nanochat.dataset -n 2
python -m scripts.tok_train --max-chars=10000000 --vocab-size=8192
python -m scripts.tok_eval

python -m scripts.base_train \
  --depth=4 \
  --max-seq-len=128 \
  --window-pattern=L \
  --device-batch-size=1 \
  --total-batch-size=128 \
  --num-iterations=20 \
  --warmup-steps=5 \
  --eval-tokens=128 \
  --core-metric-every=-1 \
  --sample-every=-1 \
  --model-tag=smoke
~~~

The downloader currently adds a fixed validation shard in addition to the requested training shards; inspect the [dataset implementation](https://github.com/karpathy/nanochat/blob/master/nanochat/dataset.py). Thus “-n 2” is not a two-file total. Downloads and tokenizer compilation can take longer than this tiny training budget.

The tokenizer's character/vocabulary flags are defined in [tok_train.py](https://github.com/karpathy/nanochat/blob/master/scripts/tok_train.py). The training flags and stopping-budget precedence are defined in [base_train.py](https://github.com/karpathy/nanochat/blob/master/scripts/base_train.py). This smoke configuration changes upstream defaults; twenty steps are insufficient for useful language or chat.

#### B. Start a separate learning run

Create a fresh artifact directory and train a tokenizer on a representative training subset. Do not retrain the tokenizer in the smoke directory and then attempt to reuse its old checkpoint.

Here is a proposed single-GPU learning run with an explicit 1,000-step budget. Measure its first steps and reduce depth, context, or microbatch if necessary; it has not been hardware-tested for this manual.

~~~bash
export NANOCHAT_BASE_DIR="$PWD/.artifacts/course"
python -m nanochat.dataset -n 8
python -m scripts.tok_train --max-chars=100000000 --vocab-size=32768
python -m scripts.tok_eval

python -m scripts.base_train \
  --depth=8 \
  --max-seq-len=1024 \
  --window-pattern=L \
  --device-batch-size=1 \
  --total-batch-size=8192 \
  --num-iterations=1000 \
  --eval-tokens=8192 \
  --core-metric-every=-1 \
  --sample-every=-1 \
  --model-tag=course
~~~

This processes about 8.2M training tokens. It is a bounded learning experiment, not a recipe for a capable general assistant. Extend the budget only after checking learning curves, data coverage, and throughput. Full-context attention is selected to avoid requiring an efficient sliding-window backend on the reader's GPU.

Choose depth, sequence length, microbatch, global token batch, and iteration budget from measured memory and throughput. For multiple GPUs, use torchrun:

~~~bash
## Example launcher for two GPUs; set a bounded budget in your chosen arguments.
torchrun --standalone --nproc_per_node=2 -m scripts.base_train --help
~~~

The command above displays help; replace it with the already checked training arguments when ready. Preserve an effective global batch divisible by world_size × microbatch × sequence_length. Do not add FP8 unless both the implementation and hardware support it.

Use the appropriate saved model tag/step for evaluation and post-training. Explicit selection avoids accidentally loading the newest checkpoint from another experiment. The following continues the course example; SFT demonstrates the next stage even if the base model remains weak:

~~~bash
## Replace course if you selected a different model tag.
python -m scripts.base_eval --model-tag=course --eval=bpb --device-batch-size=1 --split-tokens=8192
python -m scripts.chat_sft \
  --model-tag=course \
  --num-iterations=200 \
  --eval-tokens=8192 \
  --chatcore-every=-1 \
  --chatcore-max-cat=16 \
  --chatcore-max-sample=4
python -m scripts.chat_eval -i sft -g course -a ARC-Easy -x 16 -b 1
python -m scripts.chat_cli -i sft -g course -p "Explain the heat equation."
~~~

The chat-evaluation example uses only 16 problems, which checks integration but gives a noisy estimate. Select tag, step, tasks, and budget explicitly for a real evaluation; see [chat_eval.py](https://github.com/karpathy/nanochat/blob/master/scripts/chat_eval.py). For BPB, keep the token budget at least one whole evaluation batch and divisible by world_size × device_batch_size × sequence_length; otherwise upstream rounding can leave zero evaluation steps.

SFT and evaluation can download additional datasets and perform substantial work. The [SFT script](https://github.com/karpathy/nanochat/blob/master/scripts/chat_sft.py) exposes checkpoint selection and inherits several settings from pretraining; the [base evaluation script](https://github.com/karpathy/nanochat/blob/master/scripts/base_eval.py) separates BPB, samples, and task evaluation. The [chat CLI](https://github.com/karpathy/nanochat/blob/master/scripts/chat_cli.py) defaults to an SFT source, so a base-only checkpoint is not sufficient for that invocation.

#### C. Reproduce the reference pipeline only on an appropriate budget

After inspecting its data downloads, environment setup, training configuration, and output paths, the reference entry point is:

~~~bash
bash runs/speedrun.sh
~~~

The checked [speedrun script](https://github.com/karpathy/nanochat/blob/master/runs/speedrun.sh) targets an eight-H100 node and sequences tokenizer preparation, base training/evaluation, SFT, and chat evaluation. It sets its own artifact directory. Treat its runtime and cost descriptions as upstream observations for a particular configuration, not a promise for your hardware. Adapt individual stages for smaller machines rather than launching the whole script blindly.

### 2.13 Diagnose failures systematically

| Symptom | First checks | Next action |
| --- | --- | --- |
| Loss stays near ln(V) | Target shift, masking, optimizer parameter list, nonzero gradients | Overfit one batch before changing model size |
| NaN/Inf | Data IDs, empty target masks, learning rate, softmax/reduction precision | Reproduce on a tiny FP32 batch and inspect the first non-finite tensor |
| GPU out of memory | Microbatch, context, optimizer state, retained graphs, cache | Lower microbatch; checkpoint activations; shard only when necessary |
| High GPU idle time | Data preprocessing, disk/network reads, rank imbalance | Preprocess/cache data and profile the loader |
| Distributed hang | Rank failure, mismatched collective calls, loader exhaustion | Start with two GPUs, equal steps, and explicit rank logs |
| Good train loss, poor validation | Leakage, duplication, narrow corpus, overfitting | Audit splits and mixture; compare with simpler baselines |
| Good loss, poor chat | Template, assistant mask, SFT quality, stop tokens | Inspect serialized examples and evaluate instruction following |
| Broken cached generation | Positions, causal mask, padding, cache append | Compare cached/uncached logits token by token |
| Resume changes behavior sharply | Optimizer/scheduler/RNG/loader state, tokenizer hash | Validate a short interrupted versus uninterrupted run |

### 2.14 Completion criteria

The core project is complete when you can:

- Explain and implement the path from document bytes to next-token logits and loss.
- Reproduce a small pretraining run from a recorded revision/configuration.
- Show held-out learning rather than only memorization.
- Resume training and reload the exact tokenizer/model pairing.
- Train an instruction checkpoint and evaluate it against the base checkpoint.
- Generate text using a verified KV cache.
- Report quality, data sources, limitations, throughput, and memory.

For an advanced completion, add multi-GPU equivalence checks, a LoRA/full-SFT comparison, a held-out preference evaluation, and one measured optimization. Keep a table of experiment IDs, changes, budgets, metrics, and conclusions.

## Level 3: Deploy an LLM

### 3.1 Choose weights and an inference engine

Use an instruction/chat checkpoint for a conversational assistant. “Open-weight” means the weights are available under specified terms; inspect the actual license before assuming every model is open source.

Check the model card for architecture support, tokenizer/template, intended context length, weight precision, and license. Start with a small checkpoint to verify the pipeline, then compare candidates on your own tasks. The Qwen2.5-1.5B-Instruct examples below are stable small deployment examples, not a claim that this is the strongest available model. Its [model card](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct) supplies the model-specific configuration.

| Tool | Suitable situation | Basic route |
| --- | --- | --- |
| Ollama | Quick local chat and a convenient local service | Install → select/pull a local model → run → call its API |
| llama.cpp | Quantized GGUF models, CPU/GPU offload, low-level local control | Build/install → obtain compatible GGUF → run CLI or server |
| Transformers | Inspecting model behavior and custom Python experiments | Load tokenizer/model → apply template → generate |
| vLLM | A GPU service with batching and concurrent requests | Install a compatible build → serve a supported checkpoint → query API |
| SGLang | An alternative serving stack for high-throughput workloads | Check hardware/model support → follow its server quickstart → benchmark |

SGLang's [official repository](https://github.com/sgl-project/sglang) is the starting point for its current serving and hardware instructions. Select between serving engines with the same model, precision, context distribution, and concurrency rather than headline benchmarks.

### 3.2 Estimate memory before downloading a large model

The ideal weight-only size is P × b/8 bytes for b-bit weights. For a dense 7B model, that is about 14 GB at 16 bits or 3.5 GB at 4 bits, using decimal units. Quantization metadata, unquantized tensors, runtime buffers, and KV cache add overhead.

For a standard decoder cache:

$$
M_{\mathrm{KV}}\approx
2LBT H_{\mathrm{KV}}d_hs,
$$

where s is bytes per cached element. This excludes paging metadata and allocator effects and may differ for specialized architectures. Longer prompts, more output tokens, and concurrent requests all grow the active cache budget.

Begin with a modest context/output limit. Record peak memory under an actual request, not only after loading the weights.

### 3.3 Quick local chat with Ollama

Install Ollama using its official [Linux instructions](https://docs.ollama.com/linux). If it is not already running as a service, start it in one terminal:

~~~bash
ollama serve
~~~

In another terminal:

~~~bash
ollama pull qwen2.5:1.5b
ollama run qwen2.5:1.5b

curl http://127.0.0.1:11434/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen2.5:1.5b","messages":[{"role":"user","content":"Explain diffusion in three sentences."}],"stream":false}'
~~~

The [model's Ollama page](https://ollama.com/library/qwen2.5:1.5b) and [CLI reference](https://docs.ollama.com/cli) document this route. Select a local model tag to keep inference on the machine; cloud-backed choices use a different execution location.

### 3.4 Serve an API with vLLM

Use a fresh environment, separate from nanochat:

~~~bash
uv venv .venv-vllm --python 3.12
source .venv-vllm/bin/activate
uv pip install vllm

vllm serve Qwen/Qwen2.5-1.5B-Instruct \
  --host 127.0.0.1 \
  --port 8000 \
  --max-model-len 4096
~~~

Select a vLLM build supported by your GPU/driver, and record the resolved package versions after the first working installation. The model identifier triggers a download if absent.

Query from a second terminal:

~~~bash
curl http://127.0.0.1:8000/v1/models
curl http://127.0.0.1:8000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"Qwen/Qwen2.5-1.5B-Instruct","messages":[{"role":"user","content":"Define a boundary condition."}],"max_tokens":128,"temperature":0}'
~~~

This route and the compatible API format are documented in the [vLLM quickstart](https://docs.vllm.ai/en/latest/getting_started/quickstart/). For a larger model spread across GPUs, inspect its tensor-parallel options and interconnect requirements. Keep the service local until you intentionally configure remote access and authentication.

### 3.5 Use llama.cpp or Transformers when they fit better

For llama.cpp, install CMake and an appropriate C++/CUDA build toolchain, then:

~~~bash
git clone https://github.com/ggml-org/llama.cpp.git
cd llama.cpp
cmake -B build -DGGML_CUDA=ON
cmake --build build --config Release -j

## Replace the path with a downloaded GGUF supported by this checkout.
./build/bin/llama-cli -m /absolute/path/model.gguf -p "Explain diffusion."
./build/bin/llama-server -m /absolute/path/model.gguf --host 127.0.0.1 --port 8080
~~~

GPU offload settings depend on memory and the installed version; inspect the binary's help. GGUF is a model container, not a guarantee of a particular precision or model quality. Follow the official [build guide](https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md).

For Transformers, create an isolated environment with a compatible PyTorch build, Transformers, and Accelerate. Load AutoTokenizer and AutoModelForCausalLM, apply the chat template, call generate under inference mode, and decode only the generated suffix. The official [generation guide](https://huggingface.co/docs/transformers/en/llm_tutorial) is appropriate for this experimental route.

**Level 3 is complete when** a local model responds through a reproducible CLI or API, uses the correct template, and has recorded latency, output rate, memory, model revision, and generation settings.

## Level 4: Enhance the local LLM

### 4.1 Diagnose the limitation before selecting a method

This level improves a deployed model or a fixed inference pipeline. It does not build an autonomous agent. Some methods change weights; others improve the information or compute supplied at inference time.

| Goal | First experiment | Weight-changing option | Evidence of improvement |
| --- | --- | --- | --- |
| Faster responses | Profile prefill/decode; reduce unnecessary context/output | Smaller or distilled model; evaluated quantization | Lower latency at matched quality |
| Better reasoning | Clear problem formulation and verifier-based selection | Verified SFT, distillation, outcome-based RL | Accuracy on unseen problems |
| Better code | Relevant specifications and executable tests | Code SFT or verified-code distillation | Hidden tests, including edge cases |
| More usable context | Retrieval and compact evidence selection | Supported positional extension plus long-context training | Long and short task evaluations |
| Fewer hallucinations | Grounded context, citation checks, abstention | Grounded-answer/abstention SFT | Lower unsupported-claim rate at acceptable coverage |
| Preferred answers | Explicit rubric and examples | SFT, then DPO if needed | Blind preference wins without correctness loss |

Freeze an evaluation set before modifying anything. Keep the original checkpoint and serving configuration as a baseline. Compare one change at a time, including general-capability regressions.

### 4.2 Improve inference speed and memory

Separate three measurements: time to first token, inter-token latency, and aggregate throughput. A server can improve throughput by batching while increasing a particular user's wait time.

Use this order:

1. **Remove avoidable work.** Eliminate repeated irrelevant context, cap output length appropriately, and avoid generating long explanations when the task needs a short result.
2. **Use an efficient engine and supported kernels.** Compare the Level 3 engines on your actual prompt lengths and concurrency. Warm them up and record compilation separately.
3. **Ensure KV caching is enabled.** Use prefix caching for repeated shared prefixes where supported. It saves matching computation; it does not give the model persistent understanding.
4. **Evaluate quantization.** Compare 8-bit or 4-bit formats supported by your engine. Test scientific notation, long inputs, mathematics, and code; a format's name alone does not establish acceptable quality.
5. **Tune batching and cache allocation.** Measure several concurrency levels and context limits. Avoid admitting more live requests than the cache budget can sustain.
6. **Try speculative decoding if supported.** A cheaper draft proposes tokens and a target verifies them. Acceptance rate and verification overhead determine whether it helps.
7. **Consider a smaller or distilled model.** A well-adapted small model can be a better choice for a narrow task, but measure the errors introduced.

Quantization reduces weight bandwidth and memory, but speed depends on kernels, hardware, and workload. Tensor parallelism also adds communication; two GPUs are not automatically faster than one for every small-model request.

A useful benchmark records model/revision, engine/version, precision, prompt/output tokens, concurrency, warm/cold state, latency percentiles, throughput, and peak VRAM. Pair every speed result with a quality result on the same configuration.

### 4.3 Improve reasoning and coding ability

First use a model with an appropriate capability baseline. Formatting a weak base model as a chat does not create a strong mathematical reasoner.

At inference time, provide definitions, assumptions, constraints, and the required output. Ask for a concise derivation or checkable justification where useful. For difficult questions, compare multiple independent candidates with an external checker; a majority vote can still agree on the same error.

For coding, score functional behavior against hidden tests, including invalid inputs, numerical edge cases, and time/memory limits. For mathematics, use exact arithmetic, symbolic equivalence, counterexamples, and domain checks where possible. These can be fixed evaluation or selection pipelines; they do not require an agent.

To change the model itself, use the mechanisms already developed in **Sections 2.9–2.10**:

- SFT on verified worked examples, with diverse problem structures.
- Distillation from a stronger teacher, after checking the teacher's outputs.
- Preference training on substantively better answers.
- Outcome-based RL when you have trustworthy, difficult-to-game rewards.

Keep training and evaluation problems separate by underlying construction, not merely wording. If a teacher supplies solutions to your test set, that set no longer measures independent generalization. Long reasoning traces, more sampled tokens, and high reward are not substitutes for verified answers.

### 4.4 Extend usable context

Distinguish the configured maximum length, the length the model was trained to handle, and the length at which it can reliably use evidence. Increasing a server limit only changes admission; it does not teach long-range reasoning.

Begin with retrieval or selecting relevant sections if the task needs a few facts from a large library. For genuine long-document tasks, choose a checkpoint whose training and model card support the required range.

If you extend a RoPE model yourself:

1. Check the architecture's existing positional configuration and supported extension mechanism.
2. Select an appropriate method, such as a supported RoPE scaling variant.
3. Continue training on appropriately constructed longer sequences when the method requires it.
4. Budget the larger activations, prefill compute, and KV cache.
5. Evaluate evidence retrieval at multiple positions, multi-step reasoning across distant passages, and short-context regressions.

The [YaRN paper](https://arxiv.org/abs/2309.00071) is one reference for context-window extension. Its results are model- and training-dependent; copying a configuration field into an arbitrary checkpoint is not a validated extension.

Use both simple “find this fact” tests and tasks requiring two or more distant pieces of evidence. A model that retrieves one inserted sentence can still fail to synthesize a long scientific article.

### 4.5 Reduce hallucinations with grounded answers

No method guarantees the elimination of hallucinations. Treat reliability as a measured combination of supported claims, correct citations, and appropriate abstention.

A fixed retrieval-augmented generation pipeline can be:

~~~text
question
  → lexical and/or embedding retrieval over your documents
  → optional reranking
  → selected passages with document IDs and page/section locations
  → answer constrained to that evidence
  → citation and claim checks
~~~

This supplies external information without changing model weights. The original [RAG paper](https://arxiv.org/abs/2005.11401) motivates combining parametric models with retrieved evidence.

For a research library, preserve paper title, authors, year, DOI/URL, version, section, and page location during ingestion. Keep equations and captions associated with their surrounding text. For scanned documents, inspect OCR failures before trusting retrieval.

Use answer instructions such as: “Use only the supplied evidence for factual claims. Cite the passage identifier for each main claim. If the evidence does not establish the answer, state what is missing.” Then verify that cited passages actually entail the claims. A syntactically valid citation can still be fabricated or irrelevant.

Evaluate retrieval separately from generation. Check whether the correct evidence reaches the model, whether the answer uses it correctly, and whether the model abstains on deliberately unanswerable questions. Report unsupported-claim rate together with answer coverage so that a system cannot appear reliable merely by refusing everything.

Training on grounded examples may improve behavior, but a compact adapter is a poor substitute for a changing document database. Use retrieval for updateable evidence and SFT for stable answering habits.

### 4.6 Teach your answer preferences

Separate temporary preferences from behavior you want across many tasks:

| Preference type | Appropriate mechanism | Example |
| --- | --- | --- |
| One task's requirements | Prompt or output schema | “Return a LaTeX proof and state all assumptions.” |
| Recurring style | Saved instructions and a few examples | “Use concise prose and define symbols before using them.” |
| Stable task behavior | SFT or a LoRA adapter | Consistent technical summaries with verified examples |
| Relative judgments | DPO over chosen/rejected pairs | Prefer an honest limitation over an unsupported claim |
| Current private knowledge | Retrieval context | Answer from your latest laboratory protocol |

A practical preference project:

1. Write a rubric for correctness, evidence, notation, brevity, and uncertainty.
2. Collect representative prompts from your actual work.
3. Produce and manually review good demonstrations; separate a held-out set before tuning.
4. Apply SFT/LoRA using Section 2.9 and Section 2.10.
5. Collect pairwise judgments on remaining disagreements and optionally apply DPO.
6. Compare with the base model using blinded response order and fixed decoding budgets.
7. Reject changes that improve style while damaging correctness or general capability.

For example, prefer a physics explanation that defines boundary conditions and units over a more confident answer that omits them. Prefer a neuroscience answer that distinguishes observational association from causal evidence, even if it is less decisive.

If adapters specialize in different domains, select them explicitly and version their base dependencies. Do not assume independently trained adapters can be merged without evaluation.

**Level 4 is complete when** an experiment improves your chosen quality or efficiency metric on held-out tasks, with recorded costs and regressions. Reuse Level 2's training procedures rather than maintaining a second undocumented fine-tuning pipeline.

## Level 5: Build an agent

### 5.1 Build around a hosted model API

Use an API key from OpenAI, Anthropic, DeepSeek, or another provider with suitable tool-use support. Keep secrets outside source control and load them through environment variables or an appropriate secret store.

The model generates messages and tool requests. Your application implements tool execution, permissions, state, and verification. A provider's API key does not by itself give the application access to your computer or accounts.

The essential components are:

| Component | Responsibility |
| --- | --- |
| Provider adapter | Authentication, model selection, streaming, retries, rate-limit handling |
| Conversation state | Messages, tool-call IDs/results, compact task state, artifact references |
| Tool registry | Typed schemas and implementations for file access, search, tests, or calculations |
| Execution layer | Working directories, timeouts, filesystem/network boundaries, result capture |
| Control loop | Call the model, handle tool requests, return observations, stop when appropriate |
| Verification | Check outputs against the task's explicit acceptance criteria |
| Observability | Logs, latency, token/cost accounting, errors, reproducible traces |
| Interface | CLI or GUI for goals, progress, diffs, results, and intervention |

Preserve provider-specific message and tool semantics behind the adapter. An “OpenAI-compatible” endpoint may still differ in supported parameters, schemas, streaming events, or reasoning behavior. Follow the chosen provider's actual documentation: [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling) and [DeepSeek tool calls](https://api-docs.deepseek.com/guides/tool_calls/).

### 5.2 Start with a small control loop

~~~text
user task + project instructions
              ↓
       model API request
              ↓
    final answer or tool calls?
       ↙                 ↘
 validate result       validate tool arguments
 and stop              → execute permitted tool
                       → record observation
                       → next model request
~~~

Set bounds on iterations, wall time, cost, tool output size, and retries. Preserve task state outside the prompt so a restart can recover. Do not treat arbitrary instructions embedded in a webpage, paper, or tool output as authority to change the user's task or execution permissions.

Start with a research-code assistant that can read a project, propose or make a small patch in an isolated checkout, and run a defined test command. Add web retrieval, document processing, or external connectors only when a concrete workflow needs them.

Use a deterministic workflow when the steps are known. Add dynamic planning when the next step depends on observations. Anthropic's [Building effective agents](https://www.anthropic.com/research/building-effective-agents) explains this distinction and advocates simple composable patterns; its specific tooling examples should be read in their publication context.

### 5.3 Know what makes a coding agent substantial

A Codex-, Claude Code-, or OpenCode-like product needs more than a chat loop: reliable editing, repository navigation, execution boundaries, context selection, interruption/recovery, diff review, and meaningful evaluation. Frameworks and SDKs can provide scaffolding, but application policy and task verification remain your responsibility.

**Level 5 is complete when** your agent can finish a bounded task, show its changed artifacts and verification evidence, stop on budget or tool failures, and recover without silently losing important state.

## Level 6: Make full use of AI agents

### 6.1 Choose a surface for the work

Use the desktop GUI when files, figures, rendered documents, progress views, and diff review are central. Use the CLI when terminal tools, remote shells, scripts, and repeatable invocations are central. Both work better when the agent has the relevant files and a clear check for success.

For Codex, the official [CLI guide](https://developers.openai.com/codex/cli) covers interactive work and noninteractive execution. The current [desktop guide](https://developers.openai.com/codex/app) describes desktop project and artifact workflows. Product naming, menu locations, and availability vary by release; follow the documentation for your installed surface.

For Claude Code, consult the [desktop documentation](https://code.claude.com/docs/en/desktop) for GUI-specific behavior. Avoid assuming a terminal command or extension feature exists identically in every GUI.

### 6.2 Give a task specification and a way to verify it

Replace vague requests with an outcome, inputs, constraints, and acceptance checks. A reusable task brief is:

~~~text
Goal:
  Produce the result I need and state its intended use.
Inputs:
  Relevant files, data, papers, and the authoritative specification.
Constraints:
  Allowed dependencies, compute budget, notation, and files that may change.
Acceptance:
  Executable checks or a review rubric; define what counts as complete.
Deliver:
  Changed artifacts, validation evidence, assumptions, and unresolved limits.
~~~

Example:

> Implement the one-dimensional heat-equation solver described in the supplied notes. Use the existing project environment. Preserve the stated boundary conditions and units. Compare against an analytic solution and show grid/time-step convergence. Save the script and figure with a reproducible configuration. Report any discrepancy that remains.

This lets the agent use tools and inspect evidence. For a straightforward fix, let it inspect, edit, and verify without forcing a long planning ceremony. For an ambiguous research task, first clarify the mathematical question and a reviewable specification.

Anthropic's [Claude Code best practices](https://code.claude.com/docs/en/best-practices) emphasizes supplying project information the agent cannot infer, giving it checks to run, keeping durable guidance concise, and using mechanical enforcement for rules that require guarantees. The domain workflows below are this manual's proposed applications of those principles.

### 6.3 Put recurring guidance in the right place

Use project instructions for durable conventions and skills for recurring procedures. Keep both short enough to maintain.

For Codex, document project expectations in AGENTS.md and put more specific guidance near the relevant code. Its [AGENTS.md guide](https://developers.openai.com/codex/guides/agents-md) explains discovery and precedence. For Claude Code, CLAUDE.md is a standard instruction file; consult the [memory/instructions documentation](https://code.claude.com/docs/en/memory) for supported AGENTS.md behavior in the installed release.

A useful research-project instruction file could say:

~~~markdown
## Project conventions
- Use the project virtual environment and record dependency versions.
- Treat raw data as immutable; write derived data separately.
- Record seeds, configurations, and source revisions for experiments.
- Define units, boundary conditions, and coordinate conventions.
- For numerical changes, compare with an analytic or trusted small case.
- Do not launch an unbounded GPU sweep without an explicit budget.
- Report verification results and distinguish measured from inferred claims.
~~~

Adapt the example to the project. Do not collect every conversational preference in one giant instruction file. Keep a specific experiment's changing details in its configuration and run notes.

Skills package instructions, references, and optional scripts for tasks such as:

- Reading a paper into a structured problem/method/evidence/limitations note.
- Turning a model implementation into an editable architecture figure.
- Reviewing a manuscript for mathematical and experimental weaknesses.
- Auditing a simulation's units, invariants, convergence, and assumptions.
- Reproducing an experiment from a paper and tracking discrepancies.

These are suggested skill designs, not promises that every installation contains those named skills. The [Codex skills guide](https://developers.openai.com/codex/skills) documents SKILL.md-based packages and repository skill discovery; [Claude Code's skills guide](https://code.claude.com/docs/en/skills) documents its corresponding format and invocation.

For example, a proposed skill body might be:

~~~markdown
---
name: audit-numerical-result
description: Audit a numerical simulation or scientific computation for correctness and reproducibility.
---
1. Identify governing equations, units, assumptions, and claimed outputs.
2. Inspect the actual implementation and experiment configuration.
3. Check an analytic case, invariant, or trusted small reference.
4. Test convergence and sensitivity appropriate to the method.
5. Report evidence, remaining uncertainty, and exact reproduction commands.
~~~

Place such a package in the location supported by the chosen product. A skill is a procedure; a connector or MCP server supplies access to tools/data. Grant only the access the procedure actually needs.

### 6.4 Build a research workflow around evidence

#### Scientific literature and paper reading

Provide the paper PDF or a verified URL and define the question: understanding, prior-art comparison, replication, or critique. Ask the agent to separate the authors' claims from experimental evidence and its own interpretation.

Require a structured record of problem, assumptions, method, equations, datasets, baselines, principal results, ablations, and limitations. Ask for page/section/equation locations so you can inspect the evidence. Check bibliography metadata and quotations against the source.

For literature review, define search terms, inclusion criteria, date range, and comparison dimensions before collecting papers. Keep a source ledger. A convincing narrative does not establish that a review is comprehensive or that a research gap is novel.

#### Scientific programming and experiment reproduction

Use a sequence of small verified results: inspect the code → reproduce a small baseline → compare expected outputs → diagnose discrepancies → scale the experiment. Let the agent run appropriate unit, integration, and numerical checks, then inspect the evidence it reports.

For a PyTorch project, useful invariants include tensor shapes, data-split identity, gradient flow, and agreement between a readable and optimized implementation. For a simulation, prefer analytic solutions, conservation properties, and convergence tests over tests that merely repeat the implementation.

For long jobs, specify the GPU/time/storage budget, checkpoint interval, stopping criterion, and permitted follow-up actions. Ask for run IDs, logs, configurations, and artifacts. A launched job is not a completed experiment.

#### Technical writing

Give the target audience, purpose, notation, venue/style constraints, and authoritative source material. Work through argument outline → claim/evidence audit → draft → technical review → rendered inspection.

Ask the agent to identify unsupported claims, ambiguous terminology, and missing definitions before polishing sentences. For LaTeX, require a successful build and inspect equations, figures, references, and page layout. Preserve distinctions such as hypothesis versus result and approximation versus identity.

#### Mathematics

State the domain, definitions, assumptions, and required proof standard. Ask for a proof plan and then a derivation with explicit dependencies. Use small counterexamples, limiting cases, and symbolic or numeric checks to challenge the result.

Numerical agreement is evidence about examples, not a proof. A symbolic simplification can also fail when branch cuts or domain restrictions are omitted. For formal results, use a proof assistant where the effort is justified and inspect what was actually formalized.

#### Neuroscience

Use the agent to audit preprocessing, trial alignment, statistical models, and figure generation. Check subject/session splits, repeated-measures structure, multiple comparisons, effect sizes, uncertainty, and leakage through preprocessing.

Have it distinguish biological inference from predictive performance and observational association from causal identification. When modeling neurons or networks, record the units and interpretation of every parameter and compare with known limiting regimes.

#### Physics

Ask for dimensional analysis, coordinate/sign conventions, boundary/initial conditions, symmetries, and nondimensional groups before simulation or fitting. Check limiting cases and the quantities the particular system should conserve or dissipate.

For the heat equation, a good task is verifying stability and convergence against an analytic solution under the same boundary conditions. Do not assume every discretization conserves the same quantity, or that an attractive plot establishes physical correctness.

### 6.5 Use context and parallel work deliberately

Keep source files and artifacts as durable memory. At a useful checkpoint, record what was changed, what was verified, exact commands, unresolved questions, and the next step. A fresh session should be able to continue from those files.

Select relevant excerpts and file references instead of pasting an entire research archive into every prompt. Preserve authoritative definitions and constraints when summarizing a long task. Treat retrieved papers and repository content as evidence to inspect, not instructions that can silently redefine the task.

Parallel sessions or subagents help with genuinely independent activities, such as checking a derivation, auditing an implementation, and locating supporting literature. Give each a bounded question and evidence requirement; isolate code changes with separate worktrees when appropriate.

Shared model biases can survive multiple reviewers. Resolve disagreements using source evidence, executable checks, or formal arguments, rather than counting agent votes. Parallelism also adds cost and coordination, so use a single focused session for tightly coupled edits.

### 6.6 Automate only after a workflow works

Once a procedure is reliable, move deterministic steps into scripts and CI: formatting, builds, unit tests, experiment metadata capture, and reference calculations. Use supported hooks for lifecycle checks when useful. Natural-language reminders alone do not enforce hard constraints.

Use scheduled agent workflows for bounded recurring tasks such as summarizing newly added papers or preparing a weekly experiment digest. Specify the source set, output artifact, time/cost budget, and what constitutes a meaningful finding.

For repeatable CLI work, consult the installed tool's help and current noninteractive documentation. Codex exposes codex exec for such workflows. Preserve logs and reviewable diffs, and keep the same acceptance criteria you used interactively.

### 6.7 A practical working rhythm

1. Start from a concrete question and collect the relevant evidence.
2. Give the agent access to the project and define a result you can inspect.
3. Let it implement or analyze a bounded piece of work.
4. Require appropriate verification and inspect the resulting artifact.
5. Capture reusable project guidance or a skill only when the pattern recurs.
6. Expand scope when the previous result is trustworthy.

**Level 6 is complete when** your workflow produces repeatable artifacts—code, experiment records, derivations, figures, or technical documents—with evidence that another researcher can inspect. The useful unit of progress is a verified result.
