import cn.dev33.satoken.SaManager;
import cn.dev33.satoken.context.SaHolder;
import cn.dev33.satoken.context.mock.SaRequestForMock;
import cn.dev33.satoken.context.mock.SaTokenContextMockUtil;
import cn.dev33.satoken.exception.NotLoginException;
import cn.dev33.satoken.stp.StpUtil;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.jeecg.common.constant.CommonConstant;
import org.jeecg.common.util.Md5Util;
import org.jeecg.common.util.PasswordUtil;
import org.jeecg.modules.system.controller.LoginController;
import org.jeecg.modules.system.model.SysLoginModel;
import org.jeecg.modules.zhimai.controller.CollaborationDirectoryController;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/** Private pipes to the Node integration test, never a network listener. Only synthetic users exist.
 * A fresh request context per call forces every directory lookup to validate the actual issued token.
 */
public class LiveSessionContract {
    final JdbcTemplate db = DirectoryContract.seed();
    final CollaborationDirectoryController directory = new CollaborationDirectoryController(db);
    final Map<String, NativeLoginContract.Fixture> accounts = new HashMap<>();

    LiveSessionContract() throws Exception {
        for (String id : List.of("p1", "p2", "p4")) {
            var f = new NativeLoginContract.Fixture();
            var row = db.queryForMap("select username, realname from sys_user where id=?", id);
            f.user.setId(id);
            f.user.setUsername((String)row.get("username"));
            f.user.setRealname((String)row.get("realname"));
            f.user.setPassword(PasswordUtil.encrypt(f.user.getUsername(), f.password, f.user.getSalt()));
            accounts.put(f.user.getUsername(), f);
        }
    }

    // All challenges and accounts here are in-memory fixtures. The native
    // controller still validates the exact form forwarded by the application.
    void seedChallenge(String checkKey, String challenge) throws Exception {
        for (var f : accounts.values()) {
            var key = Md5Util.md5Encode(checkKey+f.cfg.getSignatureSecret(),"utf-8")+challenge;
            f.cache.set(key, challenge, 60);
        }
    }

    Object login(JsonNode input, MockHttpServletRequest request) throws Exception {
        var direct = input.has("form");
        var body = input.path("form");
        var f = Objects.requireNonNull(accounts.get((direct ? body.path("username") : input.path("account")).asText()));
        var form = new SysLoginModel();
        form.setUsername(f.user.getUsername());
        if (direct) {
            form.setPassword(body.path("password").asText());
            form.setCheckKey(body.path("checkKey").asText());
            form.setCaptcha(body.path("captcha").asText());
        } else {
            form.setPassword(input.path("incorrect").asBoolean() ? f.password + "x" : f.password);
            form.setCheckKey(UUID.randomUUID().toString());
            form.setCaptcha(UUID.randomUUID().toString().substring(0,4));
            seedChallenge(form.getCheckKey(), form.getCaptcha());
        }
        var result = f.api.login(form, request);
        if (!result.isSuccess()) {
            if (StpUtil.isLogin()) throw new AssertionError("Rejected login created a session");
            return Map.of("success", false, "code", result.getCode());
        }
        var issued = result.getResult().getString("token");
        if (!f.user.getUsername().equals(StpUtil.getLoginIdByToken(issued))) throw new AssertionError("Principal mismatch");
        if (direct) {
            var user = (org.jeecg.modules.system.entity.SysUser)result.getResult().get("userInfo");
            return Map.of("success", true, "result", Map.of("token", issued,
                "userInfo", Map.of("loginTenantId", user.getLoginTenantId())));
        }
        return Map.of("success", true, "token", issued);
    }

    Object execute(JsonNode input) throws Exception {
        var path = input.path("path").asText();
        var request = new MockHttpServletRequest();
        request.addHeader(CommonConstant.VERSION, "v3");
        if (path.equals("fixture")) {
            return Map.of("password", accounts.get(input.path("account").asText()).password);
        }
        if (path.startsWith("/sys/randomImage/")) {
            seedChallenge(path.substring("/sys/randomImage/".length()), "a2b3");
            return Map.of("success", true, "result", "data:image/jpg;base64,QUJD");
        }
        if (path.equals("/sys/login")) return login(input, request);
        if (path.equals("membership")) {
            var enabled = input.path("enabled").asBoolean(true);
            int tenant = input.path("tenant").asInt(71);
            if (tenant != 71 && tenant != 72) throw new IllegalArgumentException();
            db.update("update sys_user set status=?, login_tenant_id=? where id='p2'", enabled ? 1 : 2, tenant);
            accounts.get("bravo").user.setStatus(enabled ? 1 : 2);
            return Map.of("success", true);
        }
        var token = input.path("token").asText();
        ((SaRequestForMock) SaHolder.getRequest()).headerMap.put(CommonConstant.X_ACCESS_TOKEN, token);
        request.addHeader(CommonConstant.X_ACCESS_TOKEN, token);
        StpUtil.checkLogin();
        var tenant = input.path("tenant").asInt();
        return switch(path) {
            case "/zhimai/directory" -> directory.directory(tenant);
            case "/zhimai/directory/studio" -> directory.studio(tenant);
            case "/sys/logout" -> accounts.get(StpUtil.getLoginIdAsString()).api.logout(request, new MockHttpServletResponse());
            default -> throw new IllegalArgumentException("Unexpected test operation");
        };
    }

    public static void main(String[] args) throws Exception {
        var out = System.out;
        System.setOut(new PrintStream(OutputStream.nullOutputStream()));
        SaManager.getConfig().setIsPrint(false).setIsLog(false).setDataRefreshPeriod(-1)
            .setTokenName(CommonConstant.X_ACCESS_TOKEN).setIsReadHeader(true).setIsShare(false);
        var json = new ObjectMapper();
        try (var reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            var test = new LiveSessionContract();
            for (String line; (line = reader.readLine()) != null;) {
                SaTokenContextMockUtil.setMockContext();
                try {
                    out.println(json.writeValueAsString(test.execute(json.readTree(line))));
                } catch (NotLoginException expired) {
                    out.println("{\"success\":false,\"code\":401}");
                } finally {
                    SaTokenContextMockUtil.clearContext();
                }
            }
        } finally {
            LoginController.cachedThreadPool.shutdownNow();
            SaManager.getSaTokenDao().destroy();
        }
    }
}
