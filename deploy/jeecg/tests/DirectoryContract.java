import cn.dev33.satoken.SaManager;
import cn.dev33.satoken.context.mock.SaTokenContextMockUtil;
import cn.dev33.satoken.stp.StpUtil;
import java.util.List;
import java.util.UUID;
import org.jeecg.common.util.PasswordUtil;
import org.jeecg.modules.zhimai.controller.CollaborationDirectoryController;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/** Component tests using real Jeecg classes, a Sa-Token mock request and disposable H2 tables.
 * No production data, password, captcha service or HTTP server is required.
 */
public class DirectoryContract {
    private static void check(boolean ok, String step) {
        if (!ok) throw new AssertionError(step);
        System.out.println("OK " + step);
    }
    static JdbcTemplate seed() {
        var db = new JdbcTemplate(new DriverManagerDataSource("jdbc:h2:mem:contract;MODE=MySQL;DB_CLOSE_DELAY=-1"));
        for (var sql: List.of(
            "create table sys_tenant(id int,name varchar,status int,del_flag int,begin_date timestamp,end_date timestamp)",
            "create table sys_user(id varchar,username varchar,realname varchar,status int,del_flag int,login_tenant_id int)",
            "create table sys_user_tenant(user_id varchar,tenant_id int,status varchar)",
            "create table sys_depart(id varchar,depart_name varchar,parent_id varchar,depart_order int,tenant_id int,status varchar,del_flag varchar)",
            "create table sys_user_depart(dep_id varchar,user_id varchar)",
            "create table sys_role(id varchar,tenant_id int,role_code varchar)",
            "create table sys_user_role(user_id varchar,role_id varchar,tenant_id int)",
            "insert into sys_tenant values(71,'Test team',1,0,null,null),(72,'Other team',1,0,null,null)",
            "insert into sys_user values('p1','alpha','Alice',1,0,71),('p2','bravo','Ben',1,0,71),('p3','charlie','Cam',2,0,71),('p4','delta','Dee',1,0,71)",
            "insert into sys_user_tenant values('p1',71,'1'),('p1',72,'1'),('p2',71,'1'),('p3',71,'1'),('p4',71,'1')",
            "insert into sys_depart values('d1','Ops',null,0,71,'1','0'),('d2','Other',null,0,72,'1','0'),('d3','Tech',null,1,71,'1','0')",
            "insert into sys_user_depart values('d1','p2'),('d2','p2'),('d3','p1')",
            "insert into sys_role values('a',71,'zhimai_studio_admin_71'),('b',71,'zhimai_collab_admin_71'),('c',72,'zhimai_studio_admin_71')",
            "insert into sys_user_role values('p1','a',71),('p2','c',71),('p2','a',72),('p3','a',71),('p4','b',71)"
        )) db.execute(sql);
        return db;
    }
    public static void main(String[] args) throws Exception {
        var db = seed();
        var api = new CollaborationDirectoryController(db);
        String password = UUID.randomUUID().toString(), salt = UUID.randomUUID().toString().substring(0,8);
        String expected = PasswordUtil.encrypt("alpha", password, salt);
        check(expected != null && !expected.isEmpty() && expected.equals(PasswordUtil.encrypt("alpha", password, salt)), "Jeecg password matches");
        check(!expected.equals(PasswordUtil.encrypt("alpha", password + "x", salt)), "wrong password differs");
        SaManager.getConfig().setIsPrint(false).setIsLog(false).setDataRefreshPeriod(-1);
        SaTokenContextMockUtil.setMockContext();
        try {
            StpUtil.login("alpha");
            var owner = api.studio(71);
            check(owner.isSuccess() && owner.getResult().admin() && !api.directory(71).getResult().admin(), "separate admin roles");
            check(owner.getResult().people().size()==3 && owner.getResult().administrators().size()==1, "only active members and admins");
            check(!api.studio(72).isSuccess() && !api.directory(0).isSuccess(), "unselected and invalid tenant denied");
            db.update("update sys_user set login_tenant_id=72 where id='p1'");
            check(!api.studio(71).isSuccess() && api.directory(72).isSuccess(), "tenant switch invalidates previous selection");
            StpUtil.logout();
            boolean denied = false;
            try { api.studio(71); } catch (cn.dev33.satoken.exception.NotLoginException e) { denied = true; }
            check(denied, "logout revokes session");
            StpUtil.login("delta");
            var board = api.directory(71);
            check(board.getResult().admin() && !api.studio(71).getResult().admin(), "collaboration role cannot administer studio");
            StpUtil.logout();
            StpUtil.login("bravo");
            var staff = api.directory(71);
            var member = api.studio(71);
            check(!member.getResult().admin() && member.getResult().people().size()==1 &&
                member.getResult().departments().size()==1 && member.getResult().me().departments().equals(List.of("d1")), "employee sees only own membership");
            db.update("update sys_user set status=2 where id='p2'");
            var revoked = api.studio(71);
            check(!revoked.isSuccess() && !api.directory(71).isSuccess(), "disabled user denied on both services");
            db.update("update sys_user set status=1 where id='p2'");
            db.update("update sys_user_tenant set status='2' where user_id='p2'");
            check(!api.directory(71).isSuccess(), "former member denied");
            db.update("update sys_user_tenant set status='1' where user_id='p2'");
            db.update("update sys_tenant set end_date=DATEADD('DAY',-1,CURRENT_TIMESTAMP) where id=71");
            check(!api.studio(71).isSuccess(), "expired tenant denied");
        } finally {
            StpUtil.logout();
            SaTokenContextMockUtil.clearContext();
            SaManager.getSaTokenDao().destroy();
        }
    }
}
