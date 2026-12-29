package org.jeecg.modules.zhimai.controller;

import cn.dev33.satoken.annotation.SaCheckLogin;
import cn.dev33.satoken.stp.StpUtil;
import java.util.*;
import org.jeecg.common.api.vo.Result;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/** Read-only, tenant scoped projection. Jeecg remains the only writer of personnel. */
@RestController
@RequestMapping("/zhimai/directory")
public class CollaborationDirectoryController {
    private final JdbcTemplate jdbc;
    public CollaborationDirectoryController(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    public record Department(String id, String name, String parent) {}
    public record Person(String id, String name, List<String> departments) {}
    public record Directory(int tenant, String organization, Person me, boolean admin,
                            List<Department> departments, Collection<Person> people,
                            Set<String> administrators) {}

    private static final String MEMBERS = """
        FROM sys_user u JOIN sys_user_tenant m ON m.user_id=u.id
        JOIN sys_tenant t ON t.id=m.tenant_id
        WHERE t.id=? AND m.status='1' AND u.status=1 AND u.del_flag=0
        AND t.status=1 AND t.del_flag=0
        AND (t.begin_date IS NULL OR t.begin_date<=CURRENT_TIMESTAMP)
        AND (t.end_date IS NULL OR t.end_date>CURRENT_TIMESTAMP)
        """;

    @SaCheckLogin
    @GetMapping
    @Transactional(readOnly = true)
    public Result<Directory> directory(@RequestHeader("X-Tenant-Id") int tenant) {
        return read(tenant, "zhimai_collab_admin_");
    }

    @SaCheckLogin
    @GetMapping("/studio")
    @Transactional(readOnly = true)
    public Result<Directory> studio(@RequestHeader("X-Tenant-Id") int tenant) {
        return read(tenant, "zhimai_studio_admin_");
    }

    private Result<Directory> read(int tenant, String rolePrefix) {
        if (tenant <= 0) return Result.error("无效的组织");
        String login = StpUtil.getLoginIdAsString();
        var rows = jdbc.query("SELECT DISTINCT u.id, t.name " + MEMBERS + " AND u.username=? AND u.login_tenant_id=?",
            (rs, i) -> new String[]{rs.getString(1), rs.getString(2)}, tenant, login, tenant);
        if (rows.size() != 1) return Result.error("该组织没有有效的成员身份");
        String user = rows.get(0)[0];
        Set<String> administrators = new LinkedHashSet<>(jdbc.queryForList("""
            SELECT DISTINCT ur.user_id FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id
            WHERE ur.tenant_id=? AND r.tenant_id=? AND r.role_code=? ORDER BY ur.user_id
            """, String.class, tenant, tenant, rolePrefix + tenant));
        boolean admin = administrators.contains(user);
        Map<String, Person> people = new LinkedHashMap<>();
        String self = admin ? "" : " AND u.id=?";
        Object[] args = admin ? new Object[]{tenant} : new Object[]{tenant,user};
        jdbc.query("SELECT DISTINCT u.id,u.realname " + MEMBERS + self + " ORDER BY u.realname,u.id",
            rs -> { String id = rs.getString(1);
                    people.put(id, new Person(id, rs.getString(2), new ArrayList<>())); }, args);
        if (!people.containsKey(user)) return Result.error("该组织没有有效的成员身份");
        Map<String, Department> departments = new LinkedHashMap<>();
        jdbc.query("""
            SELECT d.id,d.depart_name,d.parent_id,ud.user_id
            FROM sys_depart d LEFT JOIN sys_user_depart ud ON ud.dep_id=d.id
            WHERE d.tenant_id=? AND d.del_flag='0' AND d.status='1'
            """ + (admin ? "" : " AND ud.user_id=?") + " ORDER BY d.depart_order,d.id",
            rs -> {
                String id = rs.getString(1);
                departments.put(id,new Department(id,rs.getString(2),rs.getString(3)));
                Person p = people.get(rs.getString(4));
                if (p != null && !p.departments().contains(id)) p.departments().add(id);
            }, args);
        administrators.retainAll(people.keySet());
        return Result.ok(new Directory(tenant,rows.get(0)[1],people.get(user),admin,
            new ArrayList<>(departments.values()),people.values(),administrators));
    }
}
