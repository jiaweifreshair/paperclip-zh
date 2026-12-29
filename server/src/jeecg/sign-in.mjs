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
  let checkKey = "";
  async function post(path, body) {
    const response = await fetch(endpoint + path, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(26000),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "登录未完成，请重试。");
    return result;
  }
  async function challenge() {
    checkKey = captcha.value = "";
    submit.disabled = refresh.disabled = image.hidden = true;
    label.hidden = false;
    label.textContent = "加载中…";
    try {
      const data = await post("captcha", {});
      if (!data.checkKey || !data.image) throw Error();
      image.src = data.image;
      checkKey = data.checkKey;
      image.hidden = submit.disabled = false;
      label.hidden = true;
    } catch {
      label.textContent = "重新获取";
      notice.textContent = "验证码加载失败，请点击重新获取。";
    } finally {
      refresh.disabled = false;
    }
  }
  refresh.addEventListener("click", () => {
    notice.textContent = "";
    void challenge();
    captcha.focus();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!checkKey || submit.disabled) return;
    notice.textContent = "";
    submit.disabled = refresh.disabled = true;
    submit.textContent = "正在登录…";
    try {
      const result = await post("login", {
        username: username.value.trim(),
        password: password.value,
        captcha: captcha.value,
        checkKey,
      });
      if (!result.ok || !/^[A-Za-z0-9_-]{1,64}$/.test(result.prefix))
        throw Error();
      form.reset();
      location.replace(
        tasks ? "/nuphos.html" : "/" + result.prefix + "/dashboard",
      );
    } catch (error) {
      notice.textContent = /^[\u4e00-\u9fff]/.test(error.message)
        ? error.message
        : "暂时无法登录，请稍后重试。";
      submit.textContent = "登录";
      password.value = "";
      password.focus();
      await challenge();
    }
  });
  void challenge();
})();
