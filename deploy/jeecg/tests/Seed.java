import org.jeecg.common.util.PasswordUtil;
import java.nio.file.*;
public class Seed {
 public static void main(String...args)throws Exception{
 String[][] users = {{"director","陈总监","ops"},{"lin","林舟","ops"},{"xu","许宁","fin"},{"chen","陈言","content"},{"guest","跨组织成员","other"}};
 System.out.println("""
 INSERT INTO sys_tenant(id,name,status,del_flag,house_number) VALUES(731,'湖畔零售 · 联调组织',1,0,'ZM731'),(732,'隔离组织',1,0,'ZM732');
 INSERT INTO sys_depart(id,depart_name,org_code,tenant_id,status,del_flag,org_category,org_type,parent_id) VALUES
 ('ops','经营部','A01',731,'1','0','1','1',''),('fin','财务部','A02',731,'1','0','1','1',''),('content','内容部','A03',731,'1','0','1','1',''),('other','其他部门','B01',732,'1','0','1','1','');
 INSERT INTO sys_role(id,role_code,role_name,tenant_id) VALUES('zmAdmin','zhimai_collab_admin_731','智脉协同管理员',731);
 INSERT INTO sys_user_role(id,user_id,role_id,tenant_id) VALUES('ur1','member1','zmAdmin',731);
 """);
 int i=0;
 for(String[]u:users) {
 i++;
 String pwd = java.util.UUID.randomUUID().toString().replace("-","").substring(0,20)+"Aa!";
 Files.writeString(Path.of(u[0]+".pw"),pwd);
 String salt=java.util.UUID.randomUUID().toString().substring(0,8);
 int t=i==5?732:731;
 String id="member"+i;
 System.out.printf("INSERT INTO sys_user(id,username,realname,password,salt,status,del_flag,login_tenant_id,create_time,user_identity) VALUES('%s','%s','%s','%s','%s',1,0,%d,now(),1);%n",id,u[0],u[1],PasswordUtil.encrypt(u[0],pwd,salt),salt,t);
 System.out.printf("INSERT INTO sys_user_tenant(id,user_id,tenant_id,status) VALUES('t%s','%s',%d,'1');%n",id,id,t);
 System.out.printf("INSERT INTO sys_user_depart(id,user_id,dep_id) VALUES('d%s','%s','%s');%n",id,id,u[2]);
 }
 }
}
