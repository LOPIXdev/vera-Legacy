<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_DB {

	private static $allowed_tables = [
		'vera_user_mappings',
		'vera_applications',
		'vera_audit_logs',
	];

	public static function create_tables() {
		global $wpdb;
		$charset_collate = $wpdb->get_charset_collate();

		require_once ABSPATH . 'wp-admin/includes/upgrade.php';

		$prefix = $wpdb->prefix;

		$sql_mappings = "CREATE TABLE {$prefix}vera_user_mappings (
  id bigint(20) UNSIGNED NOT NULL AUTO_INCREMENT,
  wp_user_id bigint(20) UNSIGNED NOT NULL,
  vera_user_id varchar(80) NOT NULL,
  email varchar(190) NOT NULL,
  mapping_status varchar(40) NOT NULL DEFAULT 'pending',
  access_state varchar(40) NOT NULL DEFAULT 'unknown',
  whatsapp_link_state varchar(40) NOT NULL DEFAULT 'unlinked',
  linked_provider_masked varchar(120) NULL,
  active_grant_id varchar(120) NULL,
  created_at datetime NOT NULL,
  updated_at datetime NOT NULL,
  PRIMARY KEY  (id),
  UNIQUE KEY wp_user_id (wp_user_id),
  UNIQUE KEY vera_user_id (vera_user_id),
  KEY email (email),
  KEY mapping_status (mapping_status),
  KEY access_state (access_state)
) {$charset_collate};";

		$sql_applications = "CREATE TABLE {$prefix}vera_applications (
  id bigint(20) UNSIGNED NOT NULL AUTO_INCREMENT,
  wp_user_id bigint(20) UNSIGNED NULL,
  vera_user_id varchar(80) NULL,
  email varchar(190) NOT NULL,
  application_status varchar(40) NOT NULL DEFAULT 'draft',
  payload_json longtext NULL,
  admin_notes longtext NULL,
  created_at datetime NOT NULL,
  updated_at datetime NOT NULL,
  PRIMARY KEY  (id),
  KEY wp_user_id (wp_user_id),
  KEY vera_user_id (vera_user_id),
  KEY email (email),
  KEY application_status (application_status)
) {$charset_collate};";

		$sql_audit = "CREATE TABLE {$prefix}vera_audit_logs (
  id bigint(20) UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_wp_user_id bigint(20) UNSIGNED NULL,
  action varchar(120) NOT NULL,
  target_type varchar(80) NULL,
  target_id varchar(120) NULL,
  metadata_json longtext NULL,
  ip_hash varchar(128) NULL,
  user_agent_hash varchar(128) NULL,
  created_at datetime NOT NULL,
  PRIMARY KEY  (id),
  KEY actor_wp_user_id (actor_wp_user_id),
  KEY action (action),
  KEY target_type (target_type),
  KEY created_at (created_at)
) {$charset_collate};";

		dbDelta( $sql_mappings );
		dbDelta( $sql_applications );
		dbDelta( $sql_audit );
	}

	public static function get_table_name( $table ) {
		global $wpdb;
		if ( ! in_array( $table, self::$allowed_tables, true ) ) {
			return null;
		}
		return $wpdb->prefix . $table;
	}
}
