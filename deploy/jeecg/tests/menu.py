from pathlib import Path
from sys import argv
import re
# Copy standard, non-personal menu metadata only, for the empty test instance.
parents=['d7d6e2e4e2934f2c9385a623fd98c6f3','190c2b43bec6a5f7a4194a85db67d96a','3f915b2769fc80648e92d04e84ca059d','45c966826eeff4c99b8f8ebfe74511fc']
for line in Path(argv[1]).read_text().splitlines():
    m=re.match(r"INSERT INTO `sys_permission` VALUES \('([^']*)', '([^']*)'",line)
    if m and (m[1] in parents or (m[2] in parents[1:] and re.search("system:(user:(frozenBatch|edit|add|list|queryById)|depart:(edit|add|list)|role:list)'",line))):
        print(line.replace('INSERT INTO','INSERT IGNORE INTO'))
        print("INSERT IGNORE INTO sys_role_permission(id,role_id,permission_id) VALUES ('%s','zmAdmin','%s');"%(m[1],m[1]))
    if line.startswith(('INSERT INTO `sys_dict`','INSERT INTO `sys_dict_item`')) and re.search(r"(user_status|depart_status|user_identity|sex|e60495da579ac6b29c085a90870e176c|c36169beb12de8a71c8683ee7c28a503)",line):
        print(line.replace('INSERT INTO','INSERT IGNORE INTO'))
