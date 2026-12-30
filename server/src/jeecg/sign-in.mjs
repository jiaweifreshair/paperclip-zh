"use strict";
(() => {
  const form = document.querySelector("form");
  const submit = document.querySelector("#submit");
  const refresh = document.querySelector("#refresh");
  const notice = document.querySelector("#notice");
  const image = refresh.querySelector("img");
  const label = refresh.querySelector("span");
  const tasks = document.body.dataset.app === "tasks";
  const endpoint = tasks ? "/organization/tasks/" : "/organization/";
  const { username, password, captcha } = form.elements;
  const view = document.defaultView;
  const caption = document.querySelector("main p");
  const other = document.createElement("a");
  other.href = tasks ? "/" : "/nuphos.html";
  other.textContent = tasks ? "协同管理登录" : "员工登录「我的任务」";
  other.style.color = "var(--accent)";
  caption.replaceChildren(tasks ? "员工任务入口 · " : "管理员入口 · ", other);

  const holder = document.createElement("div");
  holder.style.position = "relative";
  const field = password.closest("label");
  field.before(holder);
  holder.append(field);
  const reveal = document.createElement("button");
  reveal.type = "button";
  reveal.style.cssText = "position:absolute;bottom:1px;right:2px;width:56px;height:44px;border:0;color:var(--accent);font-size:14px";
  password.style.paddingRight = "60px";
  holder.append(reveal);
  function showPassword(show) {
    password.type = show ? "text" : "password";
    reveal.textContent = show ? "隐藏" : "显示";
    reveal.setAttribute("aria-label", reveal.textContent + "密码");
  }
  showPassword(false);
  reveal.onclick = () => showPassword(password.type === "password");
  const hint = document.createElement("small");
  hint.style.color = "var(--accent)";
  hint.hidden = true;
  holder.after(hint);
  function warn(event) {
    hint.textContent = password.value !== password.value.trim()
      ? "密码首尾有空格，请确认是否需要保留。"
      : event.getModifierState?.("CapsLock") ? "大写锁定已开启。" : "";
    hint.hidden = !hint.textContent;
  }
  password.addEventListener("keyup", warn);
  password.addEventListener("input", warn);

  const timer = document.createElement("small");
  timer.id = "code-time";
  timer.style.cssText = "color:#576378;margin-top:-9px;font-variant-numeric:tabular-nums";
  refresh.parentElement.after(timer);
  captcha.setAttribute("aria-describedby", timer.id);
  captcha.placeholder = "4 位字符，不区分大小写";
  captcha.maxLength = 16;
  const clean = (text) => text.normalize("NFKC").replace(/\s/g, "");
  captcha.addEventListener("input", (e) => {
    if (!e.isComposing) captcha.value = clean(captcha.value);
  });
  let checkKey = "";
  let deadline = 0;
  let lastInput = Date.now();
  let pending = false;
  let loading = false;
  let loadFailed = false;
  const changed = "验证码已更新，请输入新图中的字符。";

  async function post(path, body) {
    const response = await fetch(endpoint + path, {
      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(26000),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(Error(result.error || ""), { status: response.status });
    return result;
  }

  function clearCode() {
    checkKey = captcha.value = timer.textContent = "";
    submit.disabled = image.hidden = true;
    label.hidden = false;
    label.textContent = "点击换图";
  }

  async function challenge(message = "") {
    if (loading || pending) return;
    loadFailed = false;
    loading = refresh.disabled = captcha.readOnly = true;
    clearCode();
    notice.textContent = message;
    label.textContent = "加载中…";
    // Both issuers expire at 60s. Include fetch time and allow for transit.
    const until = Date.now() + 57000;
    try {
      const data = await post("captcha", {});
      if (!data.checkKey || !data.image || Date.now() >= until) throw Error();
      deadline = until;
      image.src = data.image;
      checkKey = data.checkKey;
      image.hidden = submit.disabled = false;
      label.hidden = true;
      count();
    } catch {
      loadFailed = true;
      label.textContent = "重新获取";
      notice.textContent = (message ? message + " " : "") + "验证码加载失败，请点击重新获取。";
    } finally {
      loading = refresh.disabled = captcha.readOnly = false;
    }
  }

  function count() {
    if (!checkKey || pending || document.hidden) return;
    const seconds = Math.ceil((deadline - Date.now()) / 1000);
    if (seconds > 0) {
      timer.textContent = seconds + " 秒后更新 · 看不清可点击图片";
    } else if (Date.now() - lastInput < 120000) {
      void challenge(captcha.value ? changed : notice.textContent);
    } else {
      clearCode();
      timer.textContent = "验证码已过期，继续填写时自动更新。";
    }
  }

  function resume() {
    if (document.hidden || pending || loading || loadFailed) return;
    lastInput = Date.now();
    if (!checkKey || deadline <= lastInput) void challenge(captcha.value ? changed : notice.textContent);
    else count();
  }
  view.setInterval(count, 1000);
  view.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) showPassword(false);
    else resume();
  });
  form.addEventListener("focusin", (e) => {
    if (e.target === username || e.target === password || e.target === captcha) resume();
  });
  form.addEventListener("input", resume);
  refresh.addEventListener("click", () => {
    lastInput = Date.now();
    void challenge();
    captcha.focus();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!checkKey || pending || loading || submit.disabled) return;
    lastInput = Date.now();
    showPassword(false);
    if (deadline <= lastInput) {
      await challenge(changed);
      captcha.focus();
      return;
    }
    if (!username.value.trim()) {
      notice.textContent = "请输入账号。";
      username.focus();
      return;
    }
    notice.textContent = "";
    pending = submit.disabled = refresh.disabled = true;
    submit.textContent = "正在登录…";
    try {
      const result = await post("login", {
        username: username.value.trim(), password: password.value,
        captcha: clean(captcha.value), checkKey,
      });
      if (!result.ok || !/^[A-Za-z0-9_-]{1,64}$/.test(result.prefix)) throw Error();
      form.reset();
      location.replace(tasks ? "/nuphos.html" : "/" + result.prefix + "/dashboard");
    } catch (error) {
      const codeOnly = [400, 401].includes(error.status) && /^验证码/.test(error.message);
      let message = "暂时无法登录，请稍后重试。";
      if (codeOnly) message = "验证码未通过。密码已保留，请输入新图中的字符。";
      else if (error.status === 401 && /账号或密码/.test(error.message))
        message = "登录未通过。请核对账号和密码的大小写，仍有问题请联系管理员。";
      else if (error.status === 403 && !tasks && /协同管理权限/.test(error.message))
        message = "此账号没有协同管理权限，请从上方「我的任务」登录。";
      else if (error.status === 429) message = "尝试过于频繁，请稍后再试，避免连续提交。";
      else if (error.status < 500 && /^[一-龥]/.test(error.message)) message = error.message;
      if (!codeOnly) {
        password.value = "";
        hint.hidden = true;
      }
      pending = false;
      submit.textContent = "登录";
      await challenge(message);
      (codeOnly ? captcha : password).focus();
    }
  });
  void challenge();
})();
