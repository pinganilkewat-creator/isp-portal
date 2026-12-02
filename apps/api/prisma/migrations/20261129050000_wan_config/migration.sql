-- WAN editing over TR-069: PPPoE password and VLAN paths on vendor profiles
ALTER TABLE `device_profiles` ADD COLUMN `pppPasswordPath` VARCHAR(255) NULL, ADD COLUMN `wanVlanPath` VARCHAR(255) NULL;

-- Fill in the built-in profiles (new installs get these from the code)
UPDATE `device_profiles` SET `pppPasswordPath` = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.WANPPPConnection.*.Password',
  `wanVlanPath` = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.WANPPPConnection.*.X_HW_VLAN'
  WHERE `name` = 'Huawei (TR-098)' AND `builtIn` = 1;
UPDATE `device_profiles` SET `pppPasswordPath` = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.WANPPPConnection.*.Password',
  `wanVlanPath` = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.X_ZTE-COM_WANPONLinkConfig.VLANID'
  WHERE `name` = 'ZTE (TR-098)' AND `builtIn` = 1;
UPDATE `device_profiles` SET `pppPasswordPath` = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.WANPPPConnection.*.Password',
  `wanVlanPath` = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.X_CT-COM_WANGponLinkConfig.VLANIDMark'
  WHERE `name` = 'Nokia / Alcatel-Lucent (TR-098)' AND `builtIn` = 1;
UPDATE `device_profiles` SET `pppPasswordPath` = 'Device.PPP.Interface.*.Password', `wanVlanPath` = 'Device.Ethernet.VLANTermination.*.VLANID'
  WHERE `name` = 'Generic TR-181 (TP-Link, Tenda and others)' AND `builtIn` = 1;
