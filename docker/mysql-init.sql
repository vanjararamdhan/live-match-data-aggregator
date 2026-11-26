-- Tests use their own database so they never touch your local data.
CREATE DATABASE IF NOT EXISTS aggregator_test;
GRANT ALL PRIVILEGES ON aggregator_test.* TO 'aggregator'@'%';
