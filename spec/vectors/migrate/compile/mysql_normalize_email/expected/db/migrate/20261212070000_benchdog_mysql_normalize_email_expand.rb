# Benchdog Migrate: mysql_normalize_email, expand (pre-deploy). Benchdog wrote this file from the plan.
# Plan hash: 401551cace3c4ecef148ccdfb2045b0912a89b4ce7a76e2bcb48b62eb9b391f3
# Do not edit it. Change the plan, then run `benchdog migrate compile` again.
class BenchdogMysqlNormalizeEmailExpand < ActiveRecord::Migration[7.1]
  def change
    add_column :users, :email_normalized, :string, null: true, limit: 320
    # The sync triggers: they keep the two sides equal for each write.
    reversible do |dir|
      dir.up do
        execute <<~'SQL'
          CREATE TRIGGER `bdm_mysql_normalize_email_ins` BEFORE INSERT ON `users` FOR EACH ROW BEGIN IF (`new`.`email` IS NOT NULL) AND (`new`.`email_normalized` IS NULL) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF (`new`.`email_normalized` IS NOT NULL) AND (`new`.`email` IS NULL) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END
        SQL
        execute <<~'SQL'
          CREATE TRIGGER `bdm_mysql_normalize_email_upd` BEFORE UPDATE ON `users` FOR EACH ROW BEGIN IF ((NOT (`new`.`email` <=> `old`.`email`))) AND (NOT ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`)))) AND ((NOT (`new`.`email` <=> `new`.`email_normalized`))) THEN SET `new`.`email_normalized` = lower(trim(`new`.`email`)); ELSEIF ((NOT (`new`.`email_normalized` <=> `old`.`email_normalized`))) AND (NOT ((NOT (`new`.`email` <=> `old`.`email`)))) AND ((NOT (`new`.`email_normalized` <=> lower(trim(`new`.`email`))))) THEN SET `new`.`email` = `new`.`email_normalized`; END IF; END
        SQL
      end
      dir.down do
        execute <<~'SQL'
          DROP TRIGGER IF EXISTS `bdm_mysql_normalize_email_ins`
        SQL
        execute <<~'SQL'
          DROP TRIGGER IF EXISTS `bdm_mysql_normalize_email_upd`
        SQL
      end
    end
  end
end
