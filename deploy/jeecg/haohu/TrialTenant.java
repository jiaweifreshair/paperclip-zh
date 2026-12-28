// Bootstrap only the local rehearsal tenant. Run under umask 077. Pipe stdout directly to mysql.
import org.jeecg.common.util.PasswordUtil;
import java.nio.file.*;
import java.util.UUID;

class TrialTenant {
    static String uuid() { return UUID.randomUUID().toString().replace("-", ""); }
    public static void main(String[] args) throws Exception {
        Path dir = Path.of(args[0]);
        if (!"733".equals(args[1])) throw new IllegalArgumentException();
        String[][] members = {
            {"hh_owner","皓湖所有者","运营管理","A"},
            {"hh_ops","周宁（演练）","商品运营","B"},
            {"hh_review","林悦（演练）","财务复核","C"},
            {"hh_decide","陈舟（演练）","业务决策","D"}
        };
        System.out.println("""
            START TRANSACTION;
            INSERT INTO sys_tenant(id,name,status,del_flag,house_number)
              VALUES(733,'皓湖 · 协同演练',1,0,'HH733');
            INSERT INTO sys_role(id,role_code,role_name,tenant_id)
              VALUES('hh733_admin','zhimai_collab_admin_733','皓湖协同管理员',733);
            INSERT INTO sys_role_permission(id,role_id,permission_id)
              SELECT replace(uuid(),'-',''),'hh733_admin',permission_id FROM sys_role_permission WHERE role_id='zmAdmin';
        """);
        for (String[] m : members) {
            String username=m[0], id="member733"+m[3], dep="dep733"+m[3];
            Path file=dir.resolve(username+".pw");
            if (!Files.exists(file)) Files.writeString(file, uuid().substring(0,20)+"Aa!",StandardOpenOption.CREATE_NEW);
            String pwd=Files.readString(file), salt=uuid().substring(0,8);
            // Each JeecgBoot root department uses a letter and two digits.
            int ordinal = m[3].charAt(0) - 'A' + 1;
            System.out.printf("INSERT INTO sys_depart(id,depart_name,org_code,tenant_id,status,del_flag,org_category,org_type,parent_id) VALUES('%s','%s','H%02d',733,'1','0','1','1','');%n",dep,m[2],ordinal);
            System.out.printf("INSERT INTO sys_user(id,username,realname,password,salt,status,del_flag,login_tenant_id,create_time,user_identity) VALUES('%s','%s','%s','%s','%s',1,0,733,now(),1);%n",id,username,m[1],PasswordUtil.encrypt(username,pwd,salt),salt);
            System.out.printf("INSERT INTO sys_user_tenant(id,user_id,tenant_id,status) VALUES('%s','%s',733,'1');%n",uuid(),id);
            System.out.printf("INSERT INTO sys_user_depart(id,user_id,dep_id) VALUES('%s','%s','%s');%n",uuid(),id,dep);
        }
        System.out.println("INSERT INTO sys_user_role(id,user_id,role_id,tenant_id) VALUES('hh733_owner','member733A','hh733_admin',733);");
        System.out.println("COMMIT;");
    }
}
