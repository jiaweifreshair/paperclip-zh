import cn.dev33.satoken.SaManager;
import cn.dev33.satoken.context.mock.SaTokenContextMockUtil;
import cn.dev33.satoken.stp.StpUtil;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import org.jeecg.common.api.vo.Result;
import org.jeecg.common.constant.CommonConstant;
import org.jeecg.common.system.vo.LoginUser;
import org.jeecg.common.util.*;
import org.jeecg.config.JeecgBaseConfig;
import org.jeecg.modules.base.service.BaseCommonService;
import org.jeecg.modules.system.controller.LoginController;
import org.jeecg.modules.system.entity.SysUser;
import org.jeecg.modules.system.model.SysLoginModel;
import org.jeecg.modules.system.service.*;
import org.jeecg.modules.system.service.impl.SysBaseApiImpl;
import org.jeecg.modules.zhimai.controller.CollaborationDirectoryController;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/** Standalone component test. Native login/logout and directory controllers share a real Sa-Token context.
 * Substitute a single user record, a known test challenge, the audit sink, and an in-memory Redis adapter.
 * Never point this class at a running instance or use a real account.
 */
public class NativeLoginContract {
    static class Cache extends RedisUtil {
        final Map<String,Object> rows = new ConcurrentHashMap<>();
        @Override public Object get(String k) { return rows.get(k); }
        @Override public boolean set(String k, Object value, long ttl) { rows.put(k,value); return true; }
        @Override public void del(String... keys) { for (var key : keys) rows.remove(key); }
    }
    static void inject(LoginController c,String field,Object value) throws Exception {
        var f = LoginController.class.getDeclaredField(field);
        f.setAccessible(true);
        f.set(c,value);
    }
    static Object service(Class<?> type, SysUser user) {
        return Proxy.newProxyInstance(type.getClassLoader(),new Class[]{type},(proxy,method,args) ->
            switch(method.getName()) {
                case "getOne" -> user;
                case "checkUserIsEffective" -> user.getStatus()==1 ? Result.ok() : Result.error("disabled");
                case "queryUserDeparts" -> List.of();
                case "setLoginTenant","updateUserDepart","addLog" -> null;
                default -> throw new AssertionError("Unexpected service call " + method.getName());
            });
    }
    static void check(boolean ok,String step) {
        if (!ok) throw new AssertionError(step);
        System.out.println("OK " + step);
    }
    static class Fixture {
        final LoginController api = new LoginController();
        final JeecgBaseConfig cfg = new JeecgBaseConfig();
        final Cache cache = new Cache();
        final SysUser user = new SysUser();
        final String password = UUID.randomUUID().toString();

        Fixture() throws Exception {
            cfg.setSignatureSecret(UUID.randomUUID().toString());
            user.setId("p1"); user.setUsername("alpha"); user.setRealname("Alice");
            user.setStatus(1); user.setLoginTenantId(71);
            user.setSalt(UUID.randomUUID().toString().substring(0,8));
            user.setPassword(PasswordUtil.encrypt(user.getUsername(),password,user.getSalt()));
            inject(api,"jeecgBaseConfig",cfg);
            inject(api,"redisUtil",cache);
            inject(api,"sysUserService",service(ISysUserService.class,user));
            inject(api,"sysDepartService",service(ISysDepartService.class,user));
            inject(api,"baseCommonService",service(BaseCommonService.class,user));
            inject(api,"sysBaseApi",new SysBaseApiImpl(){
                @Override public LoginUser getUserByName(String username) {
                    if (!user.getUsername().equals(username)) return null;
                    var logged = new LoginUser();
                    logged.setUsername(username); logged.setRealname(user.getRealname()); return logged;
                }
            });
        }
    }

    public static void main(String[] args) throws Exception {
        SaManager.getConfig().setIsPrint(false).setIsLog(false).setDataRefreshPeriod(-1);
        SaTokenContextMockUtil.setMockContext();
        try {
            var fixture = new Fixture();
            var api = fixture.api;
            var db = DirectoryContract.seed();
            var directory = new CollaborationDirectoryController(db);
            var cfg = fixture.cfg;
            var cache = fixture.cache;
            var user = fixture.user;
            var password = fixture.password;
            var req = new MockHttpServletRequest();
            req.addHeader(CommonConstant.VERSION,"v3");
            var form = new SysLoginModel();
            form.setUsername(user.getUsername()); form.setPassword(password);
            form.setCheckKey(UUID.randomUUID().toString());
            String challenge = UUID.randomUUID().toString().substring(0,5);
            String key = Md5Util.md5Encode(form.getCheckKey()+cfg.getSignatureSecret(),"utf-8")+challenge;
            cache.set(key,challenge,60);
            check(!api.login(form,req).isSuccess() && !StpUtil.isLogin(), "native missing challenge denied");
            form.setCaptcha("invalid");
            check(api.login(form,req).getCode()==412 && !StpUtil.isLogin(), "native wrong challenge denied");
            form.setCaptcha(challenge);
            form.setPassword(password+"x");
            var bad = api.login(form,req);
            check(!bad.isSuccess() && !StpUtil.isLogin() &&
                Integer.valueOf(1).equals(cache.get(CommonConstant.LOGIN_FAIL+user.getUsername())), "native password rejection and failure counter");
            form.setPassword(password);
            var result = api.login(form,req);
            check(result.isSuccess() && StpUtil.isLogin(), "native login established Sa-Token session");
            String token = result.getResult().getString("token");
            check(token!=null && user.getUsername().equals(StpUtil.getLoginIdByToken(token)), "returned token resolves to same principal");
            check(cache.get(key)==null && cache.get(CommonConstant.LOGIN_FAIL+user.getUsername())==null, "challenge consumed and failure count cleared");
            check(directory.studio(71).getResult().admin() && !directory.directory(71).getResult().admin(), "native login resolves both application roles");
            var owner = directory.studio(71);
            req.addHeader(CommonConstant.X_ACCESS_TOKEN,token);
            check(api.logout(req,new MockHttpServletResponse()).isSuccess() && !StpUtil.isLogin() &&
                StpUtil.getLoginIdByToken(token)==null, "native logout revokes issued token");
            check(!api.login(form,req).isSuccess() && !StpUtil.isLogin(),"consumed challenge cannot log in again");
            // Feed only the directory projections to the three consumer tests, never return a credential.
            if (args.length==1) {
                var out = Files.createDirectories(Path.of(args[0]));
                var json = new ObjectMapper();
                json.writeValue(out.resolve("owner.json").toFile(),owner);
                for (String[] record : List.of(new String[]{"p4","delta","Dee"}, new String[]{"p2","bravo","Ben"})) {
                    user.setId(record[0]); user.setUsername(record[1]); user.setRealname(record[2]);
                    user.setPassword(PasswordUtil.encrypt(record[1],password,user.getSalt()));
                    form.setUsername(record[1]); form.setCheckKey(UUID.randomUUID().toString());
                    cache.set(Md5Util.md5Encode(form.getCheckKey()+cfg.getSignatureSecret(),"utf-8")+challenge,challenge,60);
                    var next = new MockHttpServletRequest();
                    next.addHeader(CommonConstant.VERSION,"v3");
                    if (!api.login(form,next).isSuccess()) throw new AssertionError("synthetic login");
                    var d = directory.directory(71);
                    if (!record[0].equals(d.getResult().me().id())) throw new AssertionError("wrong principal");
                    if (record[0].equals("p4")) {
                        if (!d.getResult().admin()) throw new AssertionError("expected board owner");
                        json.writeValue(out.resolve("board.json").toFile(),d);
                    } else {
                        if (d.getResult().admin()) throw new AssertionError("expected employee");
                        json.writeValue(out.resolve("staff.json").toFile(),d);
                        json.writeValue(out.resolve("member.json").toFile(),directory.studio(71));
                        db.update("update sys_user set status=2 where id='p2'");
                        var revoked = directory.studio(71);
                        if (revoked.isSuccess()) throw new AssertionError("expected revocation");
                        json.writeValue(out.resolve("revoked.json").toFile(),revoked);
                    }
                    StpUtil.logout();
                }
            }
        } finally {
            LoginController.cachedThreadPool.shutdownNow();
            SaTokenContextMockUtil.clearContext();
            SaManager.getSaTokenDao().destroy();
        }
    }
}
